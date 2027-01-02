/**
 * Build Studio's model (build-studio@1): plans and builds as one item with one status, their steps, the undo list, the
 * queue, the brake, the pipeline's reports and the archive row. Pure functions over the store document; nothing here
 * reads or writes anything (`store.ts` does, through the plugin's tables on axHub).
 *
 * Brought over from the old console's Build Studio (`server/model.py`), function for function, so a pipeline that
 * spoke to the old one finds the same rules here.
 *
 * The store document, as it is held while a command runs:
 *
 *   { rev, items: [ Item ], undo: [ { kind: plan | step | sub-step, at, by, index, plan?, step?, item } ],
 *     control: { paused, why, by, at, cap?, capLog, stepSlots?, … },     the live brake
 *     laneControl: { test: { paused, why, by, at } },                    the test lane's own pause
 *     apps: [ App ], appsSeeded: [ id ] }                                the app list (apps.ts)
 *
 * An Item is a plan and, once sent, the build it becomes (the same row, moved along by `status`):
 *
 *   { id, kind: "plan", title, notes, status, type, app, priority, model, tags, scopes, emergency, queueRank,
 *     createdAt, updatedAt, statusAt, sentAt, startedAt, finishedAt, by, lane, steps: [ Step ],
 *     build: { pipeline, branch, pr, ci, fixPrs, merged, split }, history: [ { at, by, from, to, why } ] }
 *
 * A Step may hold sub-steps (`subSteps: [ SubStep ]`, the field only when there is one): each has a title and its own
 * text, like a step, and a stable id. One level only: a sub-step holds none. They live inside their step, so whatever
 * moves, copies, archives or removes the step takes them with it.
 *
 * A sub build is a build of its own, made when steps of a build moved out of it after one failed (`takeMoved`). It
 * carries `parentId` (the id of the build it came from: the one field everything reads), `origin` (the failed step,
 * why, the branch that keeps the unfinished work, the tries) and `subWaiting` (true until Brett gives his word to queue
 * it). The steps that moved stay in the parent's list, marked `movedTo` (the sub build's id) and `movedWhy`. A build
 * also keeps the splitter's pieces after they are dropped (`keptPieces`: the build steps, each with `ended` once the
 * build is over); they are only read.
 *
 * Who may move the status is the contract: `studio` (a person: a tap, voice, REST, MCP) and `pipeline` (its reports).
 * While a command runs, `doc._log` collects test-log events and `doc._notify` what others should hear about; the
 * store writes the first and the plugin emits the second, then both are dropped.
 */
import { CONTRACT, MODEL_POLICY } from './contract';
import { SCHEMA, isObj as isRow } from './rows';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;
export interface Item { id: string; [key: string]: any }
export type Step = Rec;
/**
 * A sub-step of a step: a title and its own text, like a step, and a stable id. One level only: it has exactly these
 * fields, and can never hold sub-steps of its own (`subSteps` is `never`; `normSubStep` keeps nothing else).
 */
export interface SubStep { id: string; title: string; text: string; createdAt: string; updatedAt: string; subSteps?: never }
export interface Doc { rev: number; items: Item[]; [key: string]: any }
/** One try at a step that failed: what it did, what stopped it, what comes next. */
export interface Try { n: number; did: string; stopped: string; next: string }
/** Where a sub build came from: the step that failed, why, the branch that keeps its unfinished work, and the tries. */
export interface Origin { failedStep: string; why: string; branch: string; tries: Try[] }
/** One entry of the list `moved` in the pipeline host's record of a build: the steps that left it for a sub build. */
export interface MovedEntry { subId: string; steps: string[]; failedStep: string; why: string; branch: string; texts: Record<string, string>; tries: Try[] }
/** A piece the splitter made (a build step, with `covers`), kept to be read; `ended` = how it ended, once the build is over. */
export type KeptPiece = Step & { ended?: string };
/**
 * What this file adds to a plan or build (an Item) and to a step, every field optional, so a record saved before
 * them loads as it was:
 *   on a plan or build   parentId?: string          the id of the build it came from (sub builds are found by it)
 *   on a sub build       origin?: Origin, subWaiting?: boolean (true until Brett gives his word to queue it),
 *                        subQueue?: { by, at, … }   his word was given before the parent landed: queued at the landing
 *   on a moved step      movedTo?: string (the sub build's id), movedWhy?: string (why it failed)
 *   on a build           keptPieces?: KeptPiece[]
 */
export interface SubBuildFields { parentId?: string; origin?: Origin; subWaiting?: boolean; keptPieces?: KeptPiece[] }
/** One test-log event a change left on the document (`doc._log`); the store writes it into its run's row. */
export interface LogEntry { run: string; build: string; title: string; start: boolean; event: Rec; state: string; at: string; by: string; steps: number }

export const STATUSES: string[] = CONTRACT.statuses.map((s) => s.id);
export const STATUS: Record<string, (typeof CONTRACT.statuses)[number]> = Object.fromEntries(CONTRACT.statuses.map((s) => [s.id, s]));
export const NOT_STARTED = new Set(CONTRACT.statuses.filter((s) => (s as Rec).notStarted).map((s) => s.id));
export const STUDIO_MOVES = CONTRACT.studio;
export const PIPELINE_MOVES = CONTRACT.pipeline;
export const STEP_STATUSES: readonly string[] = CONTRACT.stepStatuses;
export const PRIORITIES: readonly string[] = CONTRACT.priorities;
export const MODELS: readonly string[] = CONTRACT.models;
export const TYPES: string[] = ['', ...CONTRACT.types.list.map((t) => t.id)];
const APPS_KNOWN = CONTRACT.apps.known;
const APP_FOLDERS = CONTRACT.apps.folders;
export const EDITABLE = new Set([...NOT_STARTED, 'failed']);
const CONTROL = CONTRACT.pipelineControl;
const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(v)));
export const CAP_MIN = Math.max(1, CONTROL.cap.min);
export const CAP_MAX = Math.max(CAP_MIN, CONTROL.cap.max);
export const CAP = clampInt(CONTROL.cap.default, CAP_MIN, CAP_MAX);
const CAP_LOG_MAX = 50;
export const SLOTS_MIN = Math.max(1, CONTROL.stepSlots.min);
export const SLOTS_MAX = Math.max(SLOTS_MIN, CONTROL.stepSlots.max);
export const SLOTS = clampInt(CONTROL.stepSlots.default, SLOTS_MIN, SLOTS_MAX);
export const STEP_CAP_MIN = Math.max(1, CONTROL.stepCap.min);
export const STEP_CAP_MAX = Math.max(STEP_CAP_MIN, CONTROL.stepCap.max);
export const STEP_CAP = clampInt(CONTROL.stepCap.default, STEP_CAP_MIN, STEP_CAP_MAX);
export const QLIMIT_MIN = Math.max(1, CONTROL.queueLimit.min);
export const QLIMIT_MAX = Math.max(QLIMIT_MIN, CONTROL.queueLimit.max);
export const QLIMIT = clampInt(CONTROL.queueLimit.default, QLIMIT_MIN, QLIMIT_MAX);
/** how a send past the queue limit is refused */
export const QUEUE_FULL = 'Queue full';
const LOOP_CFG = CONTROL.loopCheck;
export const LOOP_KEYS = ['repeats', 'errors', 'stallMinutes'] as const;
export const LOOP: Record<string, number> = Object.fromEntries(LOOP_KEYS.map((k) => [k, clampInt(LOOP_CFG[k]!.default, LOOP_CFG[k]!.min, LOOP_CFG[k]!.max)]));
const STARTS = new Set(CONTROL.starts);
export const FIX_CAP = Math.max(1, CONTROL.fixCap);
export const EMERGENCY_SLOTS = Math.max(0, CONTROL.emergency.slots);
export const IN_PIPELINE = new Set(CONTRACT.statuses.filter((s) => s.stage === 'pipeline').map((s) => s.id));
export const LANES: string[] = CONTRACT.lanes.list.map((x) => x.id);
const TEST = CONTRACT.lanes.test;
export const TEST_CAP = Math.max(1, TEST.cap);
export const TEST_FIX_CAP = Math.max(1, TEST.fixCap);
const TEST_ENDS = new Set(TEST.ends);
const TEST_LAND_ENDS = new Set(TEST.land.ends);
const STOP_TO: readonly string[] = CONTROL.stop.to;
const STOP_NEVER = new Set(CONTROL.stop.never);
export const TEST_LOG_SCHEMA = 'build-studio-test-run@1';
const TEST_LOG_EVENTS_MAX = 400;
export const ARCHIVE_SCHEMA = 'build-studio-archive@1';
const UNDO_MAX = 30;
const HISTORY_MAX = 60;
const TITLE_MAX = 300;
const TEXT_MAX = 100_000;
const SCOPE_RE = /^[a-z][a-z0-9-]{0,30}$/;
export const APP_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const PATH_RE = /(?<![\w./-])(?:\.\/)?((?:apps|framework|services|deploy|\.github)\/[\w./@+-]+)/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TYPE_MATCH: Array<[string, RegExp]> = CONTRACT.types.list.map((t) => [t.id, new RegExp(`(?<![a-z0-9])(?:${t.match.map((m) => escapeRe(m.toLowerCase())).join('|')})(?![a-z0-9])`)]);

/** A change the rules do not allow. `code` is what the shell answers: `not_available` (no such thing) or `invalid`. */
export class Refused extends Error {
  code: 'invalid' | 'not_available';
  /** why, in the old words: not_found | refused | invalid | conflict */
  reason: string;
  constructor(message: string, reason = 'refused') {
    super(message);
    this.name = 'Refused';
    this.reason = reason;
    this.code = reason === 'not_found' ? 'not_available' : 'invalid';
  }
}

/* ------------------------------------------------------------------ small helpers */

const isObj = (v: unknown): v is Rec => isRow(v);

const q = (s: unknown) => `'${String(s ?? '')}'`;
export const now = (): string => new Date().toISOString();
export function newId(prefix: string): string {
  const b = new Uint8Array(4);
  globalThis.crypto.getRandomValues(b);
  return `${prefix}-${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
export const text = (v: unknown, cap = TEXT_MAX): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)).slice(0, cap);
const words = (s: string) => s.split(/\s+/).filter(Boolean);
function titleOf(v: unknown): string {
  const t = words(text(v, TITLE_MAX * 2)).join(' ').slice(0, TITLE_MAX);
  if (!t) throw new Refused('a title is needed', 'invalid');
  return t;
}
const blank = (v: unknown) => v === null || v === undefined || v === '';
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/** A build's scopes (ui, server, data, …; empty = not said). */
export function scopes(v: unknown): string[] {
  const out: string[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    const s = String(raw).trim().toLowerCase();
    if (SCOPE_RE.test(s) && s !== 'all' && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 12);
}

/* ------------------------------------------------------------------ type and app */

/** An app as stored: a short slug ("Media Drop" → media-drop), or "" when it is not one. */
export function appSlug(v: unknown): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return APP_RE.test(s) ? s : '';
}

/** Names a title can say → app: the seeded apps' names, then the known apps' names (a known name wins). */
const APP_NAMES: Record<string, string> = (() => {
  const names: Record<string, string> = {};
  for (const s of CONTRACT.apps.seed) names[s.name.toLowerCase()] = s.id;
  for (const k of APPS_KNOWN) for (const n of [k.label, ...k.names]) names[n.toLowerCase()] = k.id;
  return names;
})();

/** A plan's type from its title: the first contract type one of whose words is in it, else "". */
export function inferType(title: unknown): string {
  const t = words(String(title ?? '').toLowerCase().replace(/’/g, "'")).join(' ');
  return TYPE_MATCH.find(([, rx]) => rx.test(t))?.[0] ?? '';
}

/** The app a file belongs to: a plugin, app or service by its folder, else a known app's path. */
export function appOfPath(path: unknown): string {
  const p = String(path ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  for (const pre of APP_FOLDERS) {
    if (!p.startsWith(pre)) continue;
    const tail = p.slice(pre.length);
    const cut = tail.indexOf('/');
    if (cut < 0 || !tail.slice(cut + 1)) continue;
    const name = tail.slice(0, cut);
    const known = APPS_KNOWN.find((k) => k.paths.includes(`${pre}${name}/`))?.id ?? '';
    if (known || APP_RE.test(name)) return known || name;
    break;
  }
  let best = '';
  let len = 0;
  for (const k of APPS_KNOWN) for (const x of k.paths) if (p.startsWith(x) && x.length > len) { best = k.id; len = x.length; }
  return best;
}

function most(apps: string[]): string {
  const seen = apps.filter(Boolean);
  let best = '';
  let n = 0;
  for (const a of uniq(seen)) { const c = seen.filter((x) => x === a).length; if (c > n) { best = a; n = c; } }
  return best;
}

/** A plan's app: from the files its steps touch, else paths in its notes and steps, else a name in its title. */
export function inferApp(it: Rec): string {
  const steps: Rec[] = (it.steps ?? []).filter(isObj);
  let app = most(steps.flatMap((s) => (s.files ?? []).map(appOfPath)));
  if (app) return app;
  const body = [String(it.notes ?? ''), ...steps.map((s) => `${s.title ?? ''}\n${s.text ?? ''}`)].join('\n');
  app = most([...body.matchAll(PATH_RE)].map((m) => appOfPath(m[1])));
  if (app) return app;
  const title = words(String(it.title ?? '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9:]+/g, ' ')).join(' ');
  const cut = title.indexOf(':');
  const head = (cut < 0 ? title : title.slice(0, cut)).trim();
  const rest = cut < 0 ? '' : title.slice(cut + 1).trim();
  if (rest && APP_NAMES[head]) return APP_NAMES[head]!;
  if (rest && /^new (?:[a-z]+ )?app$/.test(head)) return APP_NAMES[rest] ?? appSlug(rest);
  const flat = ` ${title.replace(/:/g, ' ')} `;
  const hits = Object.keys(APP_NAMES).filter((n) => flat.includes(` ${n} `));
  return hits.length ? APP_NAMES[hits.sort((a, b) => b.length - a.length)[0]!]! : '';
}

/* ------------------------------------------------------------------ the document */

/** A store with nothing in it: no plan, and no part until one is written. */
export const empty = (): Doc => ({ $axf: SCHEMA, rev: 0, items: [] });

/** A store document as it is read: every item filled in (never rejected), each part that is there cleaned. No part is added. */
export function normalize(doc: unknown): Doc {
  const d: Rec = isObj(doc) ? doc : {};
  const out: Doc = { ...d, $axf: SCHEMA, rev: Number(d.rev) || 0, items: [] };
  if ('undo' in d) out.undo = (Array.isArray(d.undo) ? d.undo : []).filter(isObj).slice(-UNDO_MAX);
  if ('control' in d) out.control = normPause(d.control);
  if ('laneControl' in d) out.laneControl = { test: normPause(isObj(d.laneControl) ? d.laneControl.test : null) };
  const seen = new Set<string>();
  for (const it of Array.isArray(d.items) ? d.items : []) {
    if (!isObj(it) || typeof it.id !== 'string' || seen.has(it.id)) continue;
    seen.add(it.id);
    out.items.push(normItem(it));
  }
  return out;
}

export function normItem(it: Rec): Item {
  const at = it.createdAt || now();
  const status = STATUS[it.status] ? it.status : 'planned';
  const test = it.lane === 'test';
  const item: Rec = {
    ...it, kind: 'plan', title: text(it.title, TITLE_MAX) || 'Untitled plan', notes: text(it.notes), status,
    // no field yet = worked out once; a blank that was saved stays blank
    type: 'type' in it ? (TYPES.includes(it.type) ? it.type : '') : inferType(it.title),
    app: 'app' in it ? appSlug(it.app) : inferApp(it),
    priority: PRIORITIES.includes(it.priority) ? it.priority : '',
    model: MODELS.includes(it.model) ? it.model : '',
    tags: (Array.isArray(it.tags) ? it.tags : []).filter((t: unknown) => String(t).trim()).map((t: unknown) => String(t).slice(0, 40)).slice(0, 20),
    scopes: scopes(it.scopes),
    emergency: !!it.emergency, queueRank: Number(it.queueRank) || 0,
    emergencyLane: !!it.emergencyLane && IN_PIPELINE.has(status),
    createdAt: at, updatedAt: it.updatedAt || at, statusAt: it.statusAt || at,
    sentAt: it.sentAt || '', startedAt: it.startedAt || '', finishedAt: it.finishedAt || '',
    by: text(it.by, 120), steps: (Array.isArray(it.steps) ? it.steps : []).filter(isObj).map(normStep),
    build: isObj(it.build) ? it.build : {}, history: (Array.isArray(it.history) ? it.history : []).filter(isObj).slice(-HISTORY_MAX),
    lane: test ? 'test' : '', testRun: test ? text(it.testRun, 80) : '',
    testRuns: Math.max(0, Math.trunc(Number(it.testRuns) || 0)), testLand: !!it.testLand && test,
  };
  // the build steps the splitter made (beside the plan's own steps, which stay as written): only on a build that has started
  const made = NOT_STARTED.has(status) ? [] : (Array.isArray(it.buildSteps) ? it.buildSteps : []).filter(isObj).map(normBuildStep);
  if (made.length) item.buildSteps = made; else delete item.buildSteps;
  // sub builds and kept pieces: each field only when it was saved, so an old record reads, and is written back, as it was
  for (const k of ['parentId', 'origin', 'subWaiting', 'subQueue', 'keptPieces']) delete item[k];
  if (typeof it.parentId === 'string' && it.parentId) item.parentId = text(it.parentId, 80);
  if (item.parentId && isObj(it.origin)) {
    item.origin = originOf(it.origin);
    if (it.subWaiting === true) item.subWaiting = true;
    if (isObj(it.subQueue) && status !== 'queued' && NOT_STARTED.has(status)) item.subQueue = it.subQueue;
  }
  const kept = (Array.isArray(it.keptPieces) ? it.keptPieces : []).filter(isObj).map(normKeptPiece);
  if (kept.length) item.keptPieces = kept;
  delete item.stop;
  if (isObj(it.stop) && IN_PIPELINE.has(status) && STOP_TO.includes(it.stop.to)) {
    item.stop = { to: it.stop.to, by: text(it.stop.by, 120), at: text(it.stop.at, 40), why: text(it.stop.why, 400), from: text(it.stop.from, 40) };
  }
  return item as Item;
}

/** Which lane an item is in: "test" for one sent to the test lane, else "live". */
export const laneOf = (it: Rec): string => (it.lane === 'test' ? 'test' : 'live');

/** A lane asked for by a caller; anything else is refused (an unknown lane never falls back to the live one). */
export function laneName(lane: unknown): string {
  const v = String(lane || 'live').trim().toLowerCase();
  if (!LANES.includes(v)) throw new Refused(`lane is one of ${LANES.join(', ')}`, 'invalid');
  return v;
}

/** Where a test build is over (holds no slot, ends its test-log run). Empty for a live build. */
export function endsOf(it: Rec): Set<string> {
  if (laneOf(it) !== 'test') return new Set();
  return it.testLand ? TEST_LAND_ENDS : TEST_ENDS;
}

export const inLane = (doc: Doc, lane = 'live'): Item[] => doc.items.filter((it: Item) => laneOf(it) === lane);
/** The builds that hold a slot in one lane: in the pipeline, and (test lane) not yet at one of its ends. */
export const activeIn = (doc: Doc, lane = 'live'): Item[] => inLane(doc, lane).filter((it) => IN_PIPELINE.has(it.status) && !endsOf(it).has(it.status));

/* ------------------------------------------------------------------ the test log: one row per run of a test build */

function log(doc: Doc, it: Item, kind: string, say = '', by = '', data: Rec | null = null, o: { start?: boolean; state?: string } = {}): void {
  if (laneOf(it) !== 'test' || !(o.start || it.testRun)) return; // a live build, or a run that has ended
  const at = now();
  if (o.start) {
    it.testRuns = (Number(it.testRuns) || 0) + 1;
    it.testRun = `${it.id}-r${it.testRuns}`;
  }
  const ev = { at, by: text(by, 120), kind, text: text(say, 1000), ...(data && Object.keys(data).length ? { data } : {}) };
  (doc._log ??= []).push({ run: it.testRun, build: it.id, title: it.title, start: !!o.start, event: ev, state: o.state ?? '', at, by: text(by, 120), steps: runSteps(it).length });
  if (o.state) it.testRun = '';
}

/** A test-log row with one more event: a new row when the entry starts a run. */
export function testLogRow(row: Rec | null, entry: Rec): Rec {
  const r: Rec = isObj(row) && row.id && !entry.start ? { ...row } : {
    $axf: TEST_LOG_SCHEMA, id: entry.run, build: entry.build, title: entry.title, lane: 'test', state: 'running',
    startedBy: entry.by, startedAt: entry.at, finishedAt: '', steps: entry.steps ?? 0, events: [],
  };
  r.title = entry.title;
  r.events = [...(r.events ?? []), entry.event].slice(-TEST_LOG_EVENTS_MAX);
  if (entry.state) { r.state = entry.state; r.finishedAt = entry.at; }
  r.updatedAt = entry.at;
  return r;
}

const CHECKS_MAX = 20;
/** A step's own "Done means" lines: short, not empty, no repeats. */
function checksOf(v: unknown): string[] {
  const out: string[] = [];
  for (const c of Array.isArray(v) ? v : []) {
    const t = text(c, 300).trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, CHECKS_MAX);
}

/** The steps a step waits for (their work, whatever the files): step ids the pipeline's splitter reported. */
const afterOf = (v: unknown): string[] => uniq((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).map((x: string) => x.slice(0, 80))).slice(0, 20);
const filesOfList = (v: unknown, keepEmpty = true): string[] => (Array.isArray(v) ? v : []).filter((f) => keepEmpty || String(f).trim()).map((f) => String(f).slice(0, 300)).slice(0, 200);

const SPLIT_WHY_MAX = 200;
/** The pipeline's splitter's own model pick for a step and its one line why: fable or opus, anything else is no pick. */
const splitPick = (model: unknown, why: unknown): { splitModel: string; splitModelWhy: string } => {
  const m = typeof model === 'string' && model && MODELS.includes(model.toLowerCase()) ? model.toLowerCase() : '';
  return { splitModel: m, splitModelWhy: m ? words(text(why, SPLIT_WHY_MAX)).join(' ') : '' };
};

/* ---- sub-steps: one level under a step */

const SUB_STEPS = CONTRACT.subSteps;
/** The most sub-steps one step holds. */
export const SUB_STEPS_MAX = Math.max(1, SUB_STEPS.max);
/** The kind of an undo entry that holds a removed sub-step. */
export const SUB_STEP_UNDO: string = SUB_STEPS.undoKind;

/** A sub-step as it is kept: its five fields and nothing else, so a second level can never be saved. */
export function normSubStep(s: Rec): SubStep {
  const at = typeof s.createdAt === 'string' && s.createdAt ? s.createdAt : now();
  return {
    id: typeof s.id === 'string' && s.id ? s.id : newId('ss'), title: text(s.title, TITLE_MAX) || 'Untitled sub-step', text: text(s.text),
    createdAt: at, updatedAt: typeof s.updatedAt === 'string' && s.updatedAt ? s.updatedAt : at,
  };
}

/** A saved list of sub-steps, cleaned: objects only, no id twice, the cap kept. */
function subStepList(v: unknown): SubStep[] {
  const out: SubStep[] = [];
  const seen = new Set<string>();
  for (const x of Array.isArray(v) ? v : []) {
    if (!isObj(x) || out.length >= SUB_STEPS_MAX) continue;
    const u = normSubStep(x);
    if (seen.has(u.id)) u.id = newId('ss');
    seen.add(u.id);
    out.push(u);
  }
  return out;
}

/** A step's sub-steps, in order ([] when it has none: the step then has no `subSteps` field at all). */
export const subStepsOf = (step: Rec | null | undefined): SubStep[] => (isObj(step) && Array.isArray(step.subSteps) ? step.subSteps : []);
/** How many sub-steps a step has (for its row). */
export const subStepCount = (step: Rec | null | undefined): number => subStepsOf(step).length;
/** A sub-step's number, from its step's: step 3's second sub-step is "3.2". `stepNumber` counts from 1, `index` from 0. */
export const subStepNumber = (stepNumber: number, index: number): string => `${stepNumber}.${index + 1}`;
/** A step's sub-steps with their numbers: [{ n: "3.1", subStep }, …]. */
export const numberedSubSteps = (step: Rec, stepNumber: number): Array<{ n: string; subStep: SubStep }> => subStepsOf(step).map((subStep, i) => ({ n: subStepNumber(stepNumber, i), subStep }));

/** The line that starts a step's sub-steps in what the pipeline is sent. */
export const SUB_STEPS_HEAD: string = SUB_STEPS.brief.head;

/**
 * A step's text as the pipeline is sent it: its own text, then every sub-step under it (number, title, full text), so
 * the splitter and the step's brief get each one and none is dropped. A step with none: its text, as it is.
 */
export function stepTextWithSubSteps(step: Rec, stepNumber: number): string {
  const subs = numberedSubSteps(step, stepNumber);
  const own = text(step.text);
  if (!subs.length) return own;
  return [own, SUB_STEPS_HEAD, ...subs.map(({ n, subStep }) => `${n} ${subStep.title}${subStep.text ? `\n${subStep.text}` : ''}`)].filter(Boolean).join('\n\n');
}

/** A plan as words to copy: its title, notes and steps, each step's sub-steps under it (3.1, 3.2). */
export function planAsText(it: Rec): string {
  const steps: Rec[] = Array.isArray(it.steps) ? it.steps : [];
  const pad = (s: unknown, by: string) => String(s).replace(/\n/g, `\n${by}`);
  return [
    `# ${it.title}`, text(it.notes).trim(),
    ...steps.map((st, i) => `${i + 1}. ${st.title}${st.text ? `\n   ${pad(st.text, '   ')}` : ''}${(st.files ?? []).length ? `\n   Files: ${(st.files as string[]).join(', ')}` : ''}`
      + numberedSubSteps(st, i + 1).map(({ n, subStep }) => `\n   ${n} ${subStep.title}${subStep.text ? `\n       ${pad(subStep.text, '       ')}` : ''}`).join('')),
  ].filter(Boolean).join('\n\n');
}

export function normStep(s: Rec): Step {
  const at = s.createdAt || now();
  const done = !!s.done;
  const status = STEP_STATUSES.includes(s.status) ? s.status : done ? 'done' : 'todo';
  const subs = subStepList(s.subSteps);
  // sub-steps: the field only when there is one, so a step saved without it reads, and is written back, as it was
  const { subSteps: _none, ...own } = s;
  return {
    ...(subs.length ? { ...s, subSteps: subs } : own), id: typeof s.id === 'string' && s.id ? s.id : newId('s'), title: text(s.title, TITLE_MAX) || 'Untitled step',
    text: text(s.text), done: done || status === 'done', status: done && status === 'todo' ? 'done' : status,
    model: MODELS.includes(s.model) ? s.model : '', ...splitPick(s.splitModel, s.splitModelWhy), files: filesOfList(s.files),
    filesFrom: s.filesFrom === 'splitter' ? 'splitter' : 'plan', after: afterOf(s.after),
    checks: checksOf(s.checks), result: text(s.result, 4000), createdAt: at, updatedAt: s.updatedAt || at,
  };
}

const COVERS_MAX = 60;
/** The planning steps a build step covers (their ids), cleaned. */
const coversOf = (v: unknown): string[] => uniq((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).map((x: string) => x.slice(0, 80))).slice(0, COVERS_MAX);

/** A build step (the splitter made it from the plan): a step, plus the planning steps it covers, its minutes and why it waits. */
export function normBuildStep(s: Rec): Step {
  const st = normStep({ ...s, filesFrom: 'splitter' });
  const minutes = Math.trunc(Number(s.minutes));
  return {
    ...st, covers: coversOf(s.covers), minutes: Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 24 * 60) : 0,
    waitWhy: words(text(s.waitWhy, 300)).join(' '), ref: text(s.ref, 80),
  };
}

const TRIES_MAX = 20;
/** The tries of a failed step, cleaned: numbered, each with what it did, what stopped it and what comes next. */
const triesOf = (v: unknown): Try[] => (Array.isArray(v) ? v : []).filter(isObj).slice(0, TRIES_MAX).map((t, i) => ({
  n: Number.isInteger(t.n) && t.n > 0 ? t.n : i + 1, did: text(t.did, 2000), stopped: text(t.stopped, 2000), next: text(t.next, 2000),
}));
/** A sub build's origin, cleaned. */
const originOf = (o: Rec): Origin => ({ failedStep: text(o.failedStep, 80), why: text(o.why, 2000), branch: text(o.branch, 200), tries: triesOf(o.tries) });
/** A kept piece as it is read: a build step, with how it ended when that was written down. */
function normKeptPiece(s: Rec): KeptPiece {
  const { ended: _e, ...rest } = normBuildStep(s);
  return typeof s.ended === 'string' && s.ended ? { ...rest, ended: text(s.ended, 200) } : rest;
}

/**
 * The steps that run: the build steps the splitter made from the plan when there are some, else the plan's own steps
 * (a plan not yet split, a build split the old way, a build that was running before build steps were kept). Everything
 * that runs, retries, stops, counts, shows in the slots or lands reads these; a plan is edited through `item.steps`.
 */
export const runSteps = (it: Rec): Step[] => (Array.isArray(it.buildSteps) && it.buildSteps.length ? it.buildSteps : it.steps ?? []);
/** Whether the splitter made this build's steps (they are kept beside the plan's own). */
export const designed = (it: Rec): boolean => Array.isArray(it.buildSteps) && it.buildSteps.length > 0;
/** The steps a model is assigned on: the plan's own while it can be edited (they are what the next split reads), else the ones that run. */
const modelSteps = (it: Rec): Step[] => (EDITABLE.has(it.status) ? it.steps ?? [] : runSteps(it));
/** Drop a build's build steps: the plan is back as it was written, nothing of the split left over. */
function dropBuildSteps(it: Item): void {
  keepPieces(it, true); // what the last run's pieces were, and how each ended, stays readable
  delete it.buildSteps;
  if (it.build?.design) { const { design: _d, ...rest } = it.build; it.build = rest; }
}

/* ------------------------------------------------------------------ finding things */

export const fold = (s: unknown): string => words(String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')).join(' ');

/** An item by id, else by its title (exact, then every word): the one the words name best. */
export function find(doc: Doc, ref: unknown): Item {
  const r = text(ref, 400).trim();
  if (!r) throw new Refused('say which plan', 'invalid');
  const byId = doc.items.find((it: Item) => it.id === r);
  if (byId) return byId;
  const f = fold(r);
  const exact = doc.items.find((it: Item) => fold(it.title) === f);
  if (exact) return exact;
  const ws = f.split(' ').filter(Boolean);
  const hits: Item[] = doc.items.filter((it: Item) => ws.length && ws.every((w) => fold(it.title).includes(w)));
  if (hits.length) return [...hits].sort((a, b) => a.title.length - b.title.length)[0]!;
  throw new Refused(`no plan ${q(r)}`, 'not_found');
}

export function findStep(item: Item, ref: unknown, steps: Step[] = item.steps): [number, Step] {
  const r = text(ref, 400).trim();
  let i = steps.findIndex((s) => s.id === r);
  if (i >= 0) return [i, steps[i]!];
  if (/^\d+$/.test(r) && Number(r) >= 1 && Number(r) <= steps.length) return [Number(r) - 1, steps[Number(r) - 1]!];
  const f = fold(r);
  i = steps.findIndex((s) => !!f && (fold(s.title) === f || f.split(' ').every((w) => fold(s.title).includes(w))));
  if (i >= 0) return [i, steps[i]!];
  throw new Refused(`no step ${q(r)} in ${q(item.title)}`, 'not_found');
}

export const indexOf = (doc: Doc, id: string): number => doc.items.findIndex((it: Item) => it.id === id);
const touch = (it: Item) => { it.updatedAt = now(); };
function editable(it: Item, what = 'changed'): void {
  if (!EDITABLE.has(it.status)) {
    throw new Refused(`${q(it.title)} is ${STATUS[it.status]!.label.toLowerCase()}: the pipeline has it, so it can't be ${what} now (recall it first if it hasn't started)`);
  }
}
const undoPush = (doc: Doc, entry: Rec) => { doc.undo = [...doc.undo, entry].slice(-UNDO_MAX); };
function clampIndex(i: unknown, n: number): number {
  const v = typeof i === 'number' ? i : typeof i === 'string' && i.trim() !== '' ? Number(i) : NaN;
  return Number.isFinite(v) ? Math.max(0, Math.min(Math.trunc(v), n)) : n;
}

/* ------------------------------------------------------------------ plans */

export interface AddPlan { notes?: string; priority?: string; model?: string; tags?: unknown[]; index?: unknown; steps?: unknown[]; by?: string; scopes?: unknown[]; type?: string | null; app?: string | null }

/** A new plan: always planned. `index` places it in the Plans list (default: the top). */
export function addPlan(doc: Doc, title: unknown, o: AddPlan = {}): Item {
  const at = now();
  if (!blank(o.type) && !TYPES.includes(o.type!)) throw new Refused(`type is one of ${TYPES.map((t) => t || 'none').join(', ')}`, 'invalid');
  if (!blank(o.app) && !appSlug(o.app)) throw new Refused('app is a short name (framework, devconsole, a plugin or app name)', 'invalid');
  if (!blank(o.priority) && !PRIORITIES.includes(o.priority!)) throw new Refused(`priority is one of ${PRIORITIES.map((p) => p || 'none').join(', ')}`, 'invalid');
  if (!blank(o.model) && !MODELS.includes(o.model!)) throw new Refused('model is fable, opus or empty (never Sonnet or Haiku)', 'invalid');
  const by = o.by ?? '';
  const it = normItem({
    ...(o.type ? { type: o.type } : {}), ...(o.app ? { app: o.app } : {}),
    id: newId('p'), title: titleOf(title), notes: text(o.notes), status: 'planned', priority: o.priority ?? '', model: o.model ?? '',
    tags: o.tags ?? [], scopes: o.scopes ?? [], createdAt: at, updatedAt: at, statusAt: at, by,
    steps: (o.steps ?? []).map((s) => (typeof s === 'string' ? { title: s } : s)),
    history: [{ at, by, from: '', to: 'planned', why: 'new plan' }],
  });
  doc.items.splice(clampIndex(blank(o.index) ? 0 : o.index, doc.items.length), 0, it);
  return it;
}

const EDIT_FIELDS = ['title', 'notes', 'type', 'app', 'priority', 'model', 'tags', 'scopes'];

export function editPlan(doc: Doc, ref: unknown, patch: unknown): Item {
  const it = find(doc, ref);
  if (!isObj(patch) || !Object.keys(patch).length) throw new Refused('nothing to change', 'invalid');
  const bad = Object.keys(patch).filter((k) => !EDIT_FIELDS.includes(k));
  if (bad.length) throw new Refused(`these can't be edited here: ${bad.join(', ')} (status moves through send / recall)`, 'invalid');
  if ('title' in patch) it.title = titleOf(patch.title);
  if ('notes' in patch) it.notes = text(patch.notes);
  if ('type' in patch) {
    if (!TYPES.includes(patch.type || '')) throw new Refused(`type is one of ${TYPES.map((t) => t || 'none').join(', ')}`, 'invalid');
    it.type = patch.type || '';
  }
  if ('app' in patch) {
    if (patch.app && !appSlug(patch.app)) throw new Refused('app is a short name (framework, devconsole, a plugin or app name)', 'invalid');
    it.app = appSlug(patch.app);
  }
  if ('priority' in patch) {
    if (!PRIORITIES.includes(patch.priority)) throw new Refused(`priority is one of ${PRIORITIES.map((p) => p || 'none').join(', ')}`, 'invalid');
    it.priority = patch.priority;
  }
  if ('model' in patch) {
    if (!MODELS.includes(patch.model)) throw new Refused(`model is one of ${MODELS.map((m) => m || 'any').join(', ')} (never Sonnet or Haiku)`, 'invalid');
    it.model = patch.model;
  }
  if ('tags' in patch) it.tags = (Array.isArray(patch.tags) ? patch.tags : []).filter((t) => String(t).trim()).map((t) => String(t).slice(0, 40)).slice(0, 20);
  if ('scopes' in patch) it.scopes = scopes(Array.isArray(patch.scopes) ? patch.scopes : patch.scopes ? [patch.scopes] : []);
  touch(it);
  return it;
}

export function removePlan(doc: Doc, ref: unknown, by = ''): Item {
  const it = find(doc, ref);
  editable(it, 'removed');
  const i = indexOf(doc, it.id);
  doc.items.splice(i, 1);
  undoPush(doc, { kind: 'plan', at: now(), by, index: i, item: it });
  return it;
}

export function duplicatePlan(doc: Doc, ref: unknown, by = ''): Item {
  const src = find(doc, ref);
  const at = now();
  const it: Item = clone(src);
  Object.assign(it, {
    id: newId('p'), title: titleOf(`${src.title} (copy)`), status: 'planned', emergency: false, emergencyLane: false, queueRank: 0, createdAt: at, updatedAt: at,
    statusAt: at, sentAt: '', startedAt: '', finishedAt: '', build: {}, by, lane: '', testRun: '', testRuns: 0, testLand: false,
    history: [{ at, by, from: '', to: 'planned', why: `copy of ${src.id}` }],
  });
  delete it.stop;
  delete it.pr;
  delete it.buildSteps; // a copy is the plan, as written
  for (const k of ['parentId', 'origin', 'subWaiting', 'subQueue', 'keptPieces']) delete it[k]; // and a plan of its own: no parent, no pieces of a run
  it.steps = it.steps.map((s: Step) => {
    const { runAt: _r, overtime: _o, kill: _k, watch: _w, stuck: _s, movedTo: _m, movedWhy: _y, ...rest } = s;
    return {
      ...rest, id: newId('s'), status: 'todo', done: false, result: '', createdAt: at, updatedAt: at,
      // the copy's sub-steps go with it, each under an id of its own
      ...(subStepCount(rest) ? { subSteps: subStepsOf(rest).map((u) => ({ ...u, id: newId('ss'), createdAt: at, updatedAt: at })) } : {}),
    };
  });
  doc.items.splice(indexOf(doc, src.id) + 1, 0, it);
  return it;
}

/** Reorder in the Plans list: to `index`, or one place by `delta` (-1 up, 1 down). */
export function movePlan(doc: Doc, ref: unknown, index?: unknown, delta?: unknown): Item {
  const it = find(doc, ref);
  const i = indexOf(doc, it.id);
  doc.items.splice(i, 1);
  const j = !blank(delta) ? i + Math.trunc(Number(delta) || 0) : clampIndex(index, doc.items.length);
  doc.items.splice(Math.max(0, Math.min(j, doc.items.length)), 0, it);
  return it;
}

/** The newest removal comes back where it was (a plan into the list, a step into its plan, a sub-step into its step). */
export function undo(doc: Doc, by = ''): Rec {
  if (!doc.undo.length) throw new Refused('nothing to undo', 'not_found');
  const u = doc.undo.pop();
  if (u.kind === 'plan') {
    const it = normItem(u.item);
    if (doc.items.some((x: Item) => x.id === it.id)) it.id = newId('p');
    doc.items.splice(clampIndex(u.index, doc.items.length), 0, it);
    return { kind: 'plan', item: it };
  }
  if (u.kind === SUB_STEP_UNDO) {
    const sub = normSubStep(isObj(u.item) ? u.item : {});
    // its step, wherever it is now (it may have been moved to another plan since)
    const home = [doc.items.find((x: Item) => x.id === u.plan), ...doc.items].find((x) => x && (x.steps as Step[]).some((s) => s.id === u.step)) as Item | undefined;
    const step = home ? (home.steps as Step[]).find((s) => s.id === u.step)! : null;
    if (home && step && subStepCount(step) < SUB_STEPS_MAX) {
      const subs = [...subStepsOf(step)];
      if (subs.some((x) => x.id === sub.id)) sub.id = newId('ss');
      subs.splice(clampIndex(u.index, subs.length), 0, sub);
      step.subSteps = subs;
      step.updatedAt = now();
      touch(home);
      return { kind: SUB_STEP_UNDO, item: home, step, subStep: sub };
    }
    // its step is gone (or full): it comes back as a step of its own, in its plan when that is still there, so nothing is lost
    let plan = doc.items.find((x: Item) => x.id === u.plan);
    if (!plan) plan = addPlan(doc, `Restored sub-step: ${sub.title}`, { by });
    const st = normStep({ title: sub.title, text: sub.text });
    plan.steps.push(st);
    touch(plan);
    return { kind: 'step', item: plan, step: st, from: SUB_STEP_UNDO };
  }
  let plan: Item;
  try { plan = find(doc, u.plan); } catch (e) {
    if (!(e instanceof Refused)) throw e;
    plan = addPlan(doc, `Restored step: ${u.item?.title ?? 'step'}`, { by });
  }
  const st = normStep(u.item);
  plan.steps.splice(clampIndex(u.index, plan.steps.length), 0, st);
  touch(plan);
  return { kind: 'step', item: plan, step: st };
}

/* ------------------------------------------------------------------ steps */

export interface AddStep { text?: string; at?: unknown; before?: unknown; after?: unknown; model?: string; files?: unknown[] }

/** A step anywhere: `before` / `after` a step (id, number or words), at an index, or at the end. */
export function addStep(doc: Doc, ref: unknown, title: unknown, o: AddStep = {}): [Item, Step] {
  const it = find(doc, ref);
  editable(it);
  const model = o.model ?? '';
  if (!MODELS.includes(model)) throw new Refused('model is fable, opus or empty', 'invalid');
  const st = normStep({ id: newId('s'), title: titleOf(title), text: text(o.text), model, files: o.files ?? [] });
  let i: number;
  if (!blank(o.before)) i = findStep(it, o.before)[0];
  else if (!blank(o.after)) i = findStep(it, o.after)[0] + 1;
  else i = clampIndex(blank(o.at) || o.at === 'end' ? it.steps.length : o.at, it.steps.length);
  it.steps.splice(i, 0, st);
  touch(it);
  return [it, st];
}

const STEP_FIELDS = ['title', 'text', 'model', 'done', 'files', 'checks'];

export function editStep(doc: Doc, ref: unknown, step: unknown, patch: unknown): [Item, Step] {
  const it = find(doc, ref);
  editable(it);
  const [, st] = findStep(it, step);
  const p: Rec = isObj(patch) ? patch : {};
  const bad = Object.keys(p).filter((k) => !STEP_FIELDS.includes(k));
  if (!Object.keys(p).length || bad.length) throw new Refused(`a step edit changes ${STEP_FIELDS.join(', ')}${bad.length ? ` (not ${bad.join(', ')})` : ''}`, 'invalid');
  const was = `${st.title}\n${st.text}`;
  if ('title' in p) st.title = titleOf(p.title);
  if ('text' in p) st.text = text(p.text);
  if (`${st.title}\n${st.text}` !== was) Object.assign(st, splitPick('', '')); // the splitter picked for the old words: it picks again at the next split
  if ('model' in p) {
    if (!MODELS.includes(p.model)) throw new Refused('model is fable, opus or empty', 'invalid');
    st.model = p.model;
  }
  if ('files' in p) { st.files = filesOfList(p.files, false); st.filesFrom = 'plan'; } // a person listed them: the splitter never guesses over them
  if ('checks' in p) {
    if (!Array.isArray(p.checks)) throw new Refused("checks is a list of 'Done means' lines", 'invalid');
    st.checks = checksOf(p.checks);
  }
  if ('done' in p) { st.done = !!p.done; st.status = st.done ? 'done' : 'todo'; }
  st.updatedAt = now();
  touch(it);
  return [it, st];
}

export function removeStep(doc: Doc, ref: unknown, step: unknown, by = ''): [Item, Step] {
  const it = find(doc, ref);
  editable(it);
  const [i, st] = findStep(it, step);
  it.steps.splice(i, 1);
  undoPush(doc, { kind: 'step', at: now(), by, plan: it.id, index: i, item: st });
  touch(it);
  return [it, st];
}

/** Reorder a step in its plan (`index` or `delta`), or move it into another plan (`to`, at `index`, default the end). */
export function moveStep(doc: Doc, ref: unknown, step: unknown, o: { to?: unknown; index?: unknown; delta?: unknown } = {}): [Item, Step] {
  const src = find(doc, ref);
  editable(src);
  const [i, st] = findStep(src, step);
  const dst = !blank(o.to) ? find(doc, o.to) : src;
  if (dst !== src) editable(dst);
  src.steps.splice(i, 1);
  const j = dst === src && !blank(o.delta) ? i + Math.trunc(Number(o.delta) || 0) : clampIndex(blank(o.index) || o.index === 'end' ? dst.steps.length : o.index, dst.steps.length);
  dst.steps.splice(Math.max(0, Math.min(j, dst.steps.length)), 0, st);
  st.updatedAt = now();
  touch(src);
  touch(dst);
  return [dst, st];
}

/* ------------------------------------------------------------------ sub-steps */

/** A sub-step of a step: by id, by its number (2, or 3.2), else by its title (exact first, then every word). */
export function findSubStep(step: Step, ref: unknown): [number, SubStep] {
  const subs = subStepsOf(step);
  const r = text(ref, 400).trim();
  let i = subs.findIndex((u) => u.id === r);
  if (i >= 0) return [i, subs[i]!];
  const n = /^(?:\d+\.)?(\d+)$/.exec(r);
  if (n && Number(n[1]) >= 1 && Number(n[1]) <= subs.length) return [Number(n[1]) - 1, subs[Number(n[1]) - 1]!];
  const f = fold(r);
  i = f ? subs.findIndex((u) => fold(u.title) === f) : -1; // its title, word for word, before a looser match
  if (i < 0 && f) i = subs.findIndex((u) => f.split(' ').every((w) => fold(u.title).includes(w)));
  if (i >= 0) return [i, subs[i]!];
  throw new Refused(`no sub-step ${q(r)} in the step ${q(step.title)}`, 'not_found');
}

/** After a step's sub-steps changed: the field is there only when there is one; the splitter picks its model again. */
function subStepsSet(it: Item, st: Step, subs: SubStep[]): void {
  if (subs.length) st.subSteps = subs; else delete st.subSteps;
  Object.assign(st, splitPick('', '')); // the splitter picked for the old words
  st.updatedAt = now();
  touch(it);
}

function roomFor(st: Step): void {
  if (subStepCount(st) >= SUB_STEPS_MAX) throw new Refused(`the step ${q(st.title)} has ${SUB_STEPS_MAX} sub-steps, the most a step holds`);
}

export interface AddSubStep { text?: string; at?: unknown; before?: unknown; after?: unknown }

/** A sub-step under a step: `before` / `after` another of its sub-steps (id, number or words), at an index, or at the end. */
export function addSubStep(doc: Doc, ref: unknown, step: unknown, title: unknown, o: AddSubStep = {}): [Item, Step, SubStep] {
  const it = find(doc, ref);
  editable(it);
  const [, st] = findStep(it, step);
  roomFor(st);
  const sub = normSubStep({ id: newId('ss'), title: titleOf(title), text: text(o.text) });
  const subs = [...subStepsOf(st)];
  let i: number;
  if (!blank(o.before)) i = findSubStep(st, o.before)[0];
  else if (!blank(o.after)) i = findSubStep(st, o.after)[0] + 1;
  else i = clampIndex(blank(o.at) || o.at === 'end' ? subs.length : o.at, subs.length);
  subs.splice(i, 0, sub);
  subStepsSet(it, st, subs);
  return [it, st, sub];
}

const SUB_STEP_FIELDS: readonly string[] = SUB_STEPS.edit;

/** Change a sub-step's title, its text, or both. Nothing else of it can be set (never sub-steps of its own). */
export function editSubStep(doc: Doc, ref: unknown, step: unknown, subStep: unknown, patch: unknown): [Item, Step, SubStep] {
  const it = find(doc, ref);
  editable(it);
  const [, st] = findStep(it, step);
  const [i, was] = findSubStep(st, subStep);
  const p: Rec = isObj(patch) ? patch : {};
  const bad = Object.keys(p).filter((k) => !SUB_STEP_FIELDS.includes(k));
  if (!Object.keys(p).length || bad.length) throw new Refused(`a sub-step edit changes ${SUB_STEP_FIELDS.join(', ')}${bad.length ? ` (not ${bad.join(', ')})` : ''}`, 'invalid');
  const sub: SubStep = { ...was, ...('title' in p ? { title: titleOf(p.title) } : {}), ...('text' in p ? { text: text(p.text) } : {}), updatedAt: now() };
  const subs = [...subStepsOf(st)];
  subs[i] = sub;
  subStepsSet(it, st, subs);
  return [it, st, sub];
}

/** Remove a sub-step; `undo` brings it back where it was. */
export function removeSubStep(doc: Doc, ref: unknown, step: unknown, subStep: unknown, by = ''): [Item, Step, SubStep] {
  const it = find(doc, ref);
  editable(it);
  const [, st] = findStep(it, step);
  const [i, sub] = findSubStep(st, subStep);
  const subs = [...subStepsOf(st)];
  subs.splice(i, 1);
  subStepsSet(it, st, subs);
  undoPush(doc, { kind: SUB_STEP_UNDO, at: now(), by, plan: it.id, step: st.id, index: i, item: sub });
  return [it, st, sub];
}

/**
 * Move a sub-step: up or down under its step (`delta`: -1 up, 1 down) or to a place (`index`), or to another step of
 * the same plan (`to`: id, number or words; at `index`, default the end). Returns the step it is under now.
 */
export function moveSubStep(doc: Doc, ref: unknown, step: unknown, subStep: unknown, o: { to?: unknown; index?: unknown; delta?: unknown } = {}): [Item, Step, SubStep] {
  const it = find(doc, ref);
  editable(it);
  const [, src] = findStep(it, step);
  const [i, sub] = findSubStep(src, subStep);
  const dst = !blank(o.to) ? findStep(it, o.to)[1] : src;
  if (dst !== src) roomFor(dst);
  const from = [...subStepsOf(src)];
  from.splice(i, 1);
  const into = dst === src ? from : [...subStepsOf(dst)];
  const j = dst === src && !blank(o.delta) ? i + Math.trunc(Number(o.delta) || 0) : clampIndex(blank(o.index) || o.index === 'end' ? into.length : o.index, into.length);
  const moved: SubStep = { ...sub, updatedAt: now() };
  into.splice(Math.max(0, Math.min(j, into.length)), 0, moved);
  if (dst !== src) subStepsSet(it, src, from);
  subStepsSet(it, dst, into);
  return [it, dst, moved];
}

/* ------------------------------------------------------------------ status: send, recall, the queue */

const history = (it: Item, from: string, to: string, by: string, why: string) => { it.history = [...it.history, { at: now(), by, from, to, why }].slice(-HISTORY_MAX); };

/** One lane's queue in the order the pipeline takes it: emergency sends first, then by queue rank. */
export const queue = (doc: Doc, lane = 'live'): Item[] => inLane(doc, lane).filter((it) => it.status === 'queued')
  .sort((a, b) => Number(b.emergency) - Number(a.emergency) || a.queueRank - b.queueRank);

function rank(doc: Doc, front: boolean, lane = 'live'): number {
  const ranks = inLane(doc, lane).filter((it) => it.status === 'queued').map((it) => it.queueRank as number);
  if (!ranks.length) return 0;
  return front ? Math.min(...ranks) - 1 : Math.max(...ranks) + 1;
}

export const allowedStudio = (status: string): string[] => [...(STUDIO_MOVES[status] ?? [])];

export interface Send { emergency?: boolean; by?: string; why?: string; lane?: unknown; land?: boolean; /** from `queueSubBuild` only: the sub build's own way into the queue */ sub?: boolean }

/**
 * planned → pending | queued, pending → queued; `emergency` (queued only) puts it at the front of the queue. A send to
 * the live queue that finds it full is refused with QUEUE_FULL (the queue limit is a setting; raise it, then send
 * again). `lane: "test"` sends it to the test lane's queue; `land` lets that test build land on main.
 */
export function send(doc: Doc, ref: unknown, to: unknown, o: Send = {}): Item {
  const it = find(doc, ref);
  const from: string = it.status;
  const lane = laneName(o.lane);
  const emergency = !!o.emergency;
  const by = o.by ?? '';
  if (to !== 'pending' && to !== 'queued') throw new Refused('send goes to pending or queued (recall brings it back to planned)', 'invalid');
  if (emergency && to !== 'queued') throw new Refused('an emergency send goes straight to queued', 'invalid');
  if (lane === 'test' && to !== 'queued') throw new Refused('a send to the test lane goes straight to its queue (to: queued)', 'invalid');
  if (o.land && lane !== 'test') throw new Refused('land goes with a send to the test lane (a live build always lands)', 'invalid');
  if (from === 'queued' && lane !== laneOf(it)) throw new Refused(`${q(it.title)} is already queued in the ${laneOf(it)} lane: recall it first to move it to the ${lane} lane`, 'conflict');
  if (from === to && !(to === 'queued' && emergency && !it.emergency)) throw new Refused(`${q(it.title)} is already ${to}`, 'conflict');
  if (from !== to && !allowedStudio(from).includes(to)) {
    throw new Refused(`${q(it.title)} is ${from}: it can go to ${allowedStudio(from).join(', ') || 'nothing from here (only the pipeline moves it)'}`, 'conflict');
  }
  if (to === 'queued' && !it.steps.length) throw new Refused(`${q(it.title)} has no steps: add at least one before queueing it`, 'invalid');
  if (to === 'queued' && isSubBuild(it) && !o.sub) {
    // a sub build is queued on Brett's word, and starts from main once the build it came from has landed
    const parent = parentOf(doc, it);
    if (it.subWaiting || (parent && !parentLanded(parent))) throw new Refused(`${q(it.title)} is a sub build${parent ? ` of ${q(parent.title)}` : ''}: queue it with "queue sub build" (it starts once that build has landed)`, 'conflict');
  }
  if (to === 'queued' && from !== 'queued' && lane === 'live') {
    const ql = queueLimit(doc);
    if (ql.full) throw new Refused(`${QUEUE_FULL} (${ql.count} of ${ql.limit}): ${q(it.title)} was not queued. Raise the queue limit to queue it.`, 'conflict');
  }
  const at = now();
  it.status = to; it.statusAt = at; it.sentAt = at;
  if (from !== 'queued') { it.lane = lane === 'test' ? 'test' : ''; it.testLand = !!o.land && lane === 'test'; }
  it.emergency = to === 'queued' ? emergency : false;
  it.queueRank = to === 'queued' && (from !== 'queued' || emergency) ? rank(doc, emergency, laneOf(it)) : to === 'queued' ? it.queueRank : 0;
  const say = o.why || (emergency ? 'emergency: front of the queue'
    : laneOf(it) === 'test' && from !== 'queued' ? (it.testLand ? 'sent to the test lane to land' : 'sent to the test lane') : `sent to ${to}`);
  dropBuildSteps(it); // a send starts from the plan: the splitter makes the build steps anew
  history(it, from, to as string, by, say);
  if (from !== 'queued') log(doc, it, 'sent', say, by, { steps: it.steps.map((s: Step) => s.title), ...(it.testLand ? { land: true } : {}) }, { start: true });
  touch(it);
  return it;
}

/**
 * Anything not started comes back (to planned, or queued → pending); a failed build is re-planned. A build the pipeline
 * is running is asked to stop: it keeps its status and slot until the pipeline reports it stopped and cleared.
 */
export function recall(doc: Doc, ref: unknown, to: unknown = 'planned', o: { by?: string; why?: string } = {}): Item {
  const it = find(doc, ref);
  const from: string = it.status;
  const by = o.by ?? '';
  const why = o.why ?? '';
  if (to !== 'planned' && to !== 'pending') throw new Refused('recall goes to planned or pending', 'invalid');
  if (from === to) throw new Refused(`${q(it.title)} is already ${to}`, 'conflict');
  if (IN_PIPELINE.has(from) && !endsOf(it).has(from)) return askStop(doc, it, to, { by, why });
  if (endsOf(it).has(from) && to === 'planned') {
    // a test build is over at its ends: it can be re-planned from any of them
  } else if (!allowedStudio(from).includes(to)) {
    throw new Refused(`${q(it.title)} is ${STATUS[from]!.label.toLowerCase()}: it has started, so only the pipeline moves it now`, 'conflict');
  }
  const at = now();
  it.status = to; it.statusAt = at; it.emergency = false; it.queueRank = 0;
  if (to === 'planned') it.sentAt = '';
  const pipe = it.build?.pipeline;
  if (pipe && from === 'queued') it.build = { ...it.build, pipeline: { ...pipe, state: 'recalled', note: 'Recalled before it started', at } };
  dropBuildSteps(it); // the plan is back as it was written, with no build steps left over
  history(it, from, to, by, why || `recalled to ${to}`);
  if (it.testRun) log(doc, it, 'recalled', why || `recalled to ${to}`, by, null, { state: 'recalled' });
  if (to === 'planned') { it.lane = ''; it.testRun = ''; it.testLand = false; }
  touch(it);
  return it;
}

/** Ask the pipeline to stop a running build and bring it back to `to`. Nothing moves here. Refused while landing. */
export function askStop(doc: Doc, it: Item, to = 'planned', o: { by?: string; why?: string } = {}): Item {
  const from: string = it.status;
  if (STOP_NEVER.has(from)) throw new Refused(`${q(it.title)} is ${STATUS[from]!.label.toLowerCase()}: its PR is being merged into main, so it can't be pulled back now`, 'conflict');
  if (!STOP_TO.includes(to)) throw new Refused(`a running build goes back to ${STOP_TO.join(' or ')}`, 'invalid');
  if (it.stop?.to === to) throw new Refused(`${q(it.title)} is already being stopped (asked by ${it.stop.by || 'someone'} at ${it.stop.at})`, 'conflict');
  it.stop = { to, by: text(o.by, 120), at: now(), why: text(o.why, 400), from };
  const say = o.why || `stop asked: back to ${to} once its runs are stopped and its PRs, branches and worktrees are gone`;
  history(it, from, from, o.by ?? '', say);
  log(doc, it, 'note', say, o.by ?? '');
  (doc._notify ??= []).push({ kind: 'stop', id: it.id, title: it.title, to, by: text(o.by, 120) });
  touch(it);
  return it;
}

/** The pipeline's report that a build asked to stop is stopped and cleared: back to stop.to with its steps to do. */
function stopped(doc: Doc, it: Item, report: Rec, by: string): Item {
  const stop = it.stop;
  const from: string = it.status;
  const at = now();
  const old: Rec = it.build ?? {};
  const done: Rec = isObj(report.stopped) ? report.stopped : {};
  const note = text(report.note, 400) || `stopped and cleared: back to ${stop.to}`;
  Object.assign(it, { status: stop.to, statusAt: at, emergency: false, emergencyLane: false, queueRank: 0, startedAt: '', finishedAt: '' });
  if (stop.to === 'planned') it.sentAt = '';
  keepPieces(it, true); // the pieces stay readable, each with how it ended
  if (designed(it)) delete it.buildSteps; // the plan's own steps were never run or changed: they are the plan again, nothing left over
  else for (const st of it.steps as Step[]) { // split the old way: the plan's steps ran, so they are put back to do
    Object.assign(st, { status: 'todo', done: false, result: '', updatedAt: at });
    for (const k of ['runAt', 'overtime', 'kill', 'watch', 'stuck']) delete st[k];
  }
  delete it.pr;
  const cleared: Rec = {};
  for (const k of ['stoppedRuns', 'closed', 'removed']) if (Array.isArray(done[k]) && done[k].length) cleared[k] = done[k].map((x: unknown) => text(x, 300)).slice(0, 50);
  it.build = {
    stopped: {
      at, by: stop.by || by, from, to: stop.to, why: stop.why || '', branch: text(old.branch, 200), pr: old.pr?.number ?? null,
      fixPrs: (old.fixPrs ?? []).map((x: Rec) => x.number).filter((n: unknown) => Number.isInteger(n)), ...cleared, note,
    },
  };
  delete it.stop;
  history(it, from, stop.to, by, note);
  if (it.testRun) log(doc, it, 'recalled', note, by, { from, ...cleared }, { state: 'recalled' });
  if (stop.to === 'planned') { it.lane = ''; it.testRun = ''; it.testLand = false; }
  touch(it);
  return it;
}

/** Where a queued build sits and the places it may take (1-based): emergency sends stay ahead of the rest. */
export function queuePlaces(doc: Doc, ref: unknown): { place: number; size: number; first: number; last: number } {
  const it = find(doc, ref);
  if (it.status !== 'queued') throw new Refused(`${q(it.title)} is ${it.status}: only a queued build moves in the queue (one that has started can't)`, 'conflict');
  const qq = queue(doc, laneOf(it));
  const ems = qq.filter((x) => x.emergency).length;
  const [first, last] = it.emergency ? [1, ems] : [ems + 1, qq.length];
  return { place: qq.findIndex((x) => x.id === it.id) + 1, size: qq.length, first, last };
}

/** Move a queued build to a place in its lane's queue: `place` (1 to N), `to` front | back, or `delta` -1 | 1. */
export function moveQueue(doc: Doc, ref: unknown, o: { place?: unknown; to?: unknown; delta?: unknown; by?: string } = {}): Item {
  const it = find(doc, ref);
  const pl = queuePlaces(doc, it.id);
  const delta = Math.trunc(Number(o.delta) || 0);
  let want: number | null;
  if (o.to) {
    if (o.to !== 'front' && o.to !== 'back') throw new Refused('to is front or back', 'invalid');
    want = o.to === 'front' ? pl.first : pl.last;
  } else if (delta) {
    want = pl.place + (delta > 0 ? 1 : -1);
  } else {
    want = rangeValue(o.place, 1, Math.max(1, pl.size));
    if (want === null) throw new Refused(`place is a whole number from 1 to ${pl.size} (the builds in the queue)`, 'invalid');
  }
  if (want < pl.first || want > pl.last) {
    if (delta) return it;
    throw new Refused(`${q(it.title)} can take places ${pl.first} to ${pl.last}: ${it.emergency ? 'an emergency send stays ahead of the rest' : 'emergency sends stay ahead of the rest'}`, 'conflict');
  }
  if (want === pl.place) return it;
  const qq = queue(doc, laneOf(it)).filter((x) => x.id !== it.id);
  qq.splice(want - 1, 0, it);
  qq.forEach((x, n) => { x.queueRank = n; }); // one clean rank per place, in the new order
  history(it, 'queued', 'queued', o.by ?? '', `queue place ${pl.place} → ${want}`);
  touch(it);
  return it;
}

/** The brake's numbers put on a document's control the way the model reads them (never saved: `withoutKnobs`). */
export function withKnobs(doc: Doc, knobs: Record<string, number>): Doc {
  doc.control = {
    ...normPause(doc.control), cap: knobs.buildsAtOnce, stepSlots: knobs.stepSlots, queueLimit: knobs.queueLimit, stepCap: knobs.stepMinutes,
    loopCheck: { repeats: knobs['loop.repeats'], errors: knobs['loop.errors'], stallMinutes: knobs['loop.stallMinutes'] },
  };
  return doc;
}
/**
 * A document as a command works on it: every part in place, the brake's numbers on its control.
 * `closeDoc` undoes it before the write, so a part with nothing in it is no row and the numbers stay settings.
 */
export function openDoc(doc: Doc, knobs: Record<string, number>): Doc {
  doc.undo = (Array.isArray(doc.undo) ? doc.undo : []).filter(isObj).slice(-UNDO_MAX);
  doc.laneControl = { test: normPause(isObj(doc.laneControl) ? doc.laneControl.test : null) };
  return withKnobs(doc, knobs);
}
export function closeDoc(doc: Doc): Doc {
  const c = normPause(doc.control);
  if (c.paused || c.why || c.by || c.at) doc.control = c; else delete doc.control;
  if (!doc.undo?.length) delete doc.undo;
  const t = normPause(doc.laneControl?.test);
  if (t.paused || t.why || t.by || t.at) doc.laneControl = { test: t }; else delete doc.laneControl;
  delete doc._notify;
  return doc;
}


/* ------------------------------------------------------------------ the brake: pause, cap, step slots, queue limit
 *
 * The numbers (builds at once, step slots, the queue limit, the step time cap, the loop check's limits) are settings
 * of the plugin (KNOBS above). They are put on `doc.control` while a command runs (`withKnobs`) and read from there.
 */

export function rangeValue(v: unknown, lo: number, hi: number): number | null {
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : /^-?\d+$/.test(String(v).trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}
const capValue = (v: unknown) => rangeValue(v, CAP_MIN, CAP_MAX);
const slotsValue = (v: unknown) => rangeValue(v, SLOTS_MIN, SLOTS_MAX);
const stepCapValue = (v: unknown) => rangeValue(v, STEP_CAP_MIN, STEP_CAP_MAX);
const qlimitValue = (v: unknown) => rangeValue(v, QLIMIT_MIN, QLIMIT_MAX);
const loopValue = (key: string, v: unknown) => ((LOOP_KEYS as readonly string[]).includes(key) ? rangeValue(v, LOOP_CFG[key]!.min, LOOP_CFG[key]!.max) : null);

function capLog(v: unknown, value: (x: unknown) => number | null = capValue, def = CAP): Rec[] {
  const out: Rec[] = [];
  for (const e of Array.isArray(v) ? v : []) {
    if (isObj(e) && value(e.to) !== null) out.push({ from: value(e.from) ?? def, to: value(e.to), by: text(e.by, 120), at: text(e.at, 40), why: text(e.why, 400) });
  }
  return out.slice(-CAP_LOG_MAX);
}

function loopLog(v: unknown): Rec[] {
  const out: Rec[] = [];
  for (const e of Array.isArray(v) ? v : []) {
    if (isObj(e) && (LOOP_KEYS as readonly string[]).includes(e.limit) && loopValue(e.limit, e.to) !== null) {
      out.push({ limit: e.limit, from: loopValue(e.limit, e.from) ?? LOOP[e.limit], to: loopValue(e.limit, e.to), by: text(e.by, 120), at: text(e.at, 40), why: text(e.why, 400) });
    }
  }
  return out.slice(-CAP_LOG_MAX);
}

export function normPause(c: unknown): Rec {
  const x: Rec = isObj(c) ? c : {};
  return { paused: !!x.paused, why: text(x.why, 400), by: text(x.by, 120), at: text(x.at, 40) };
}

export function normControl(c: unknown): Rec {
  const x: Rec = isObj(c) ? c : {};
  const out: Rec = normPause(x);
  if (capValue(x.cap) !== null) out.cap = capValue(x.cap); // unset = the contract's default
  out.capLog = capLog(x.capLog);
  if (slotsValue(x.stepSlots) !== null) out.stepSlots = slotsValue(x.stepSlots);
  out.stepSlotsLog = capLog(x.stepSlotsLog, slotsValue, SLOTS);
  if (stepCapValue(x.stepCap) !== null) out.stepCap = stepCapValue(x.stepCap);
  out.stepCapLog = capLog(x.stepCapLog, stepCapValue, STEP_CAP);
  const lc: Rec = isObj(x.loopCheck) ? x.loopCheck : {};
  out.loopCheck = Object.fromEntries(LOOP_KEYS.filter((k) => loopValue(k, lc[k]) !== null).map((k) => [k, loopValue(k, lc[k])]));
  out.loopCheckLog = loopLog(x.loopCheckLog);
  if (qlimitValue(x.queueLimit) !== null) out.queueLimit = qlimitValue(x.queueLimit);
  out.queueLimitLog = capLog(x.queueLimitLog, qlimitValue, QLIMIT);
  return out;
}

/** Every step run going now, across every build in the pipeline (both lanes), oldest first. */
export function stepRuns(doc: Doc): Rec[] {
  const out: Rec[] = [];
  for (const it of doc.items as Item[]) {
    if (!IN_PIPELINE.has(it.status)) continue;
    runSteps(it).forEach((st, i) => {
      if (st.status === 'running') {
        out.push({ id: it.id, title: it.title, lane: laneOf(it), step: st.id, stepTitle: st.title || '', n: i + 1, since: st.runAt || st.updatedAt || '', model: stepModel(it, st).model, result: text(st.result, 300) });
      }
    });
  }
  return out.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
}

/** The step slots: total (the setting), used, free, over, one row per slot; with `itemId` also what that build may take. */
export function stepSlots(doc: Doc, itemId = ''): Rec {
  const c = normControl(doc.control);
  const total: number = c.stepSlots ?? SLOTS;
  const runs = stepRuns(doc);
  const rows = [...runs.map((r, i) => ({ slot: i + 1, ...r })), ...Array.from({ length: Math.max(0, total - runs.length) }, (_, i) => ({ slot: runs.length + i + 1, empty: true }))];
  const out: Rec = { total, default: SLOTS, min: SLOTS_MIN, max: SLOTS_MAX, used: runs.length, free: Math.max(0, total - runs.length), over: runs.length > total, slots: rows, log: c.stepSlotsLog };
  if (itemId) {
    const ahead = slotsAhead(doc, itemId);
    const reserved = ahead.reduce((n, a) => n + a.due, 0);
    Object.assign(out, { id: itemId, ahead, reserved, freeFor: Math.max(0, out.free - reserved) });
  }
  return out;
}

type Order = [boolean, string, number];
const cmpOrder = (a: Order, b: Order) => Number(a[0]) - Number(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2];
/** Where each build stands in the pipeline: an emergency send first, then the one that started first. */
function order(doc: Doc): Record<string, Order> {
  return Object.fromEntries((doc.items as Item[]).map((it, n) => [it.id, [!it.emergency, it.startedAt || '~', n] as Order]));
}

/** The builds ahead of one build in line that have steps due to start now: each gets a step slot first. */
export function slotsAhead(doc: Doc, itemId: string): Rec[] {
  const rk = order(doc);
  const me = find(doc, itemId);
  const out: Rec[] = [];
  const all = LANES.flatMap((lane) => activeIn(doc, lane)).sort((a, b) => cmpOrder(rk[a.id]!, rk[b.id]!));
  for (const o of all) {
    if (o.id === me.id || cmpOrder(rk[o.id]!, rk[me.id]!) >= 0 || o.status !== 'building' || o.stop) continue;
    let todo = dueSteps(o).filter((s) => (s.status || 'todo') === 'todo').map((s) => s.id as string);
    const held = new Set(todo.length ? stepWaits(doc, o.id, todo).map((w) => w.step) : []);
    todo = todo.filter((x) => !held.has(x));
    if (todo.length) out.push({ id: o.id, title: o.title, due: todo.length, steps: todo });
  }
  return out;
}

/** One lane's brake as everyone sees it: paused, the cap, how many builds are in the pipeline and how many may start. */
export function control(doc: Doc, lane = 'live'): Rec {
  if (lane === 'test') {
    const c = normPause(doc.laneControl?.test);
    const active = activeIn(doc, 'test').length;
    const room = c.paused ? 0 : Math.max(0, TEST_CAP - active);
    return {
      ...c, lane: 'test', cap: TEST_CAP, capDefault: TEST_CAP, capMin: TEST_CAP, capMax: TEST_CAP, capLog: [], fixCap: TEST_FIX_CAP, active, room,
      stepSlots: stepSlots(doc), stepCap: stepCap(doc), loopCheck: loopCheck(doc),
      startable: pick(doc, 'test', room, room)[0].length, held: pick(doc, 'test', 1e6, 1e6)[1],
    };
  }
  const c = normControl(doc.control);
  const cap: number = c.cap ?? CAP;
  const capLogRows = c.capLog;
  for (const k of ['cap', 'capLog', 'stepSlots', 'stepSlotsLog', 'stepCap', 'stepCapLog', 'loopCheck', 'loopCheckLog', 'queueLimit', 'queueLimitLog']) delete c[k];
  const running = activeIn(doc, 'live');
  const active = running.length;
  const room = c.paused ? 0 : Math.max(0, cap - active);
  const emRoom = c.paused ? 0 : Math.max(0, cap + EMERGENCY_SLOTS - active);
  return {
    ...c, lane: 'live', cap, capDefault: CAP, capMin: CAP_MIN, capMax: CAP_MAX, capLog: capLogRows, fixCap: FIX_CAP, active, room,
    stepSlots: stepSlots(doc), stepCap: stepCap(doc), loopCheck: loopCheck(doc), queueLimit: queueLimit(doc),
    emergencySlots: EMERGENCY_SLOTS, emergencyActive: running.filter((it) => it.emergencyLane).length, emergencyRoom: emRoom,
    startable: pick(doc, 'live', room, emRoom)[0].length, held: pick(doc, 'live', 1e6, 1e6)[1],
  };
}

/* ------------------------------------------------------------------ two builds over the same files */

/** Whether a build ends up on main: every live build, and a test build sent with land. */
export const lands = (it: Item): boolean => laneOf(it) === 'live' || !!it.testLand;

/** The files a build touches as far as Build Studio knows: every step's files and every fix PR's `touches`. */
export function filesOf(it: Item): Set<string> {
  const fs = new Set<string>();
  for (const s of runSteps(it)) for (const f of s.files ?? []) if (f) fs.add(f);
  for (const fx of (it.build?.fixPrs ?? []) as Rec[]) for (const f of fx.touches ?? []) if (f) fs.add(f);
  return fs;
}

type Holder = [Item, Set<string>];
/** The builds in the pipeline (any lane) that land and list files: each holds its files until it is over. */
const holders = (doc: Doc, but = ''): Holder[] => LANES.flatMap((lane) => activeIn(doc, lane))
  .filter((it) => it.id !== but && lands(it) && filesOf(it).size).map((it) => [it, filesOf(it)] as Holder);
const clash = (fs: Set<string>, claimed: Holder[]): Rec[] => claimed.filter(([, ofs]) => common(fs, ofs).size)
  .map(([o, ofs]) => ({ id: o.id, title: o.title, status: o.status, files: [...common(fs, ofs)].sort().slice(0, 20) }));

/** The queued builds that may start now in one lane, and the ones held because they would fight over files. */
function pick(doc: Doc, lane: string, room: number, emRoom: number, limit: number | null = null): [Item[], Rec[]] {
  const claimed = holders(doc);
  const out: Item[] = [];
  const held: Rec[] = [];
  for (const it of queue(doc, lane)) {
    if (limit !== null && out.length >= Math.max(0, limit)) break;
    const fs = lands(it) ? filesOf(it) : new Set<string>();
    const cl = fs.size && !it.emergency ? clash(fs, claimed) : [];
    if (cl.length) {
      held.push({ id: it.id, title: it.title, waitingOn: cl, why: `same files as ${cl.map((c) => `${q(c.title)} (${c.files.slice(0, 3).join(', ')})`).join(', ')}` });
      claimed.push([it, fs]); // it keeps its files: a later build touching them waits behind it, never jumps it
      continue;
    }
    if (room > 0) room -= 1;
    else if (!(it.emergency && emRoom > 0)) break;
    emRoom -= 1;
    out.push(it);
    if (fs.size) claimed.push([it, fs]);
  }
  return [out, held];
}

/* ------------------------------------------------------------------ two step runs on the same files */

export const FILES_TAKEN = 'a step on the same files is running or due first';
export const SLOTS_AHEAD = 'the free step slots go to builds ahead in line first';

/** A step that no longer holds another: done or skipped. */
const over = (s: Step | undefined): boolean => !!s && (s.status === 'done' || s.status === 'skipped');

/**
 * Whether a build still runs in rounds, the way builds ran before the rule "no rounds": only a build that is already
 * in the pipeline and does not carry `noRounds: true`. A build that has not started is read by the new rule.
 */
export const inRounds = (it: Rec): boolean => IN_PIPELINE.has(it.status) && it.noRounds !== true && it.build?.noRounds !== true;

/** "Prove it …": the step that tries out what the others built; it waits for every step before it (host/runner.py PROVES_RE). */
const PROVES_RE = /^prove\b/i;

/** The steps of a build a step still waits for: the steps in its `after` list that are not done or skipped, and for a
 * "Prove it" step every step before it too (as host/runner.py plan_steps; `byId` is in the plan's order). */
const needs = (st: Step, byId: Map<string, Step>): Step[] => {
  const ids: string[] = [...((st.after ?? []) as string[])];
  if (PROVES_RE.test(String(st.title ?? '')) || PROVES_RE.test(String(st.text ?? ''))) {
    for (const id of byId.keys()) { if (id === st.id) break; if (!ids.includes(id)) ids.push(id); }
  }
  return ids.filter((a) => a !== st.id && byId.has(a) && !over(byId.get(a))).map((a) => byId.get(a)!);
};

/**
 * The steps of a build that run now or are next: its running steps, and every todo step whose `after` steps are all
 * done or skipped, in the plan's order (no rounds; a slot is the only other thing a step needs). A failed step stops
 * new ones from starting while the running ones finish. A build still in rounds (`inRounds`) gives the todo steps of
 * its current group instead.
 */
export function dueSteps(it: Item): Step[] {
  const steps: Step[] = runSteps(it);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const running = steps.filter((s) => s.status === 'running');
  if (!inRounds(it)) {
    if (steps.some((s) => s.status === 'failed')) return running;
    return [...running, ...steps.filter((s) => (s.status || 'todo') === 'todo' && !needs(s, byId).length)];
  }
  for (const g of roundGroups(steps)) {
    const sts = g.map((x) => byId.get(x)).filter(Boolean) as Step[];
    if (sts.every((s) => s.status === 'done' || s.status === 'skipped')) continue;
    if (sts.some((s) => s.status === 'failed')) return running;
    return [...running, ...sts.filter((s) => (s.status || 'todo') === 'todo')];
  }
  return running;
}

/**
 * The steps of a build that may not start now. Inside its own build a step waits only for a step in its `after` list
 * that is not done or skipped (`needs: true` on what it waits on): a file two of its steps both list holds neither, and
 * a step that lists no files is held by nothing else. Between builds nothing changed: a step waits on a running step of
 * another build that lands and lists a file it lists, and on a due step of a build ahead of it. A build still in rounds
 * (`inRounds`) is held the old way: also by its own running steps and the steps before it in the same start, on files.
 */
export function stepWaits(doc: Doc, itemId: string, stepIds: string[], files: Record<string, unknown> | null = null): Rec[] {
  const it = find(doc, itemId);
  if (!lands(it)) return [];
  const mine = new Map<string, Step>(runSteps(it).map((s) => [s.id, s]));
  const old = inRounds(it);
  const rk = order(doc);
  const others = LANES.flatMap((lane) => activeIn(doc, lane)).filter((o) => o.id !== it.id && lands(o));
  const out: Rec[] = [];
  const starting: Step[] = [];
  for (const sid of stepIds) {
    let st = mine.get(sid);
    if (st && files && Array.isArray(files[sid])) st = { ...st, files: (files[sid] as unknown[]).map(String).filter((f) => f.trim()) };
    if (!st) continue;
    const need: Rec[] = old ? [] : needs(st, mine)
      .map((s) => ({ id: it.id, title: it.title, step: s.id, stepTitle: s.title || '', status: s.status || 'todo', files: [], needs: true }));
    if (need.length) { out.push({ step: sid, title: st.title || '', waitingOn: need }); continue; }
    if (!(st.files ?? []).length) continue;
    const fs = new Set<string>(st.files);
    const on: Array<[Item, Step]> = old ? runSteps(it).filter((s) => s.id !== sid && s.status === 'running').map((s) => [it, s]) : [];
    for (const o of others) {
      const theirs = cmpOrder(rk[o.id]!, rk[it.id]!) < 0 && !o.stop ? dueSteps(o) : runSteps(o).filter((s) => s.status === 'running');
      for (const s of theirs) on.push([o, s]);
    }
    if (old) for (const s of starting) on.push([it, s]);
    const hits = on.filter(([, s]) => (s.files ?? []).length && common(fs, s.files).size)
      .map(([o, s]) => ({ id: o.id, title: o.title, step: s.id, stepTitle: s.title || '', status: s.status || 'todo', files: [...common(fs, s.files)].sort().slice(0, 20) }));
    if (hits.length) out.push({ step: sid, title: st.title || '', waitingOn: hits });
    else starting.push(st);
  }
  return out;
}

/** One wait in plain words. */
export const waitsText = (w: Rec): string => `step ${q(w.title || w.step)} waits for ${(w.waitingOn as Rec[]).slice(0, 3)
  .map((x) => `${q(x.stepTitle || x.step)} of ${q(x.title)} (${x.status}; ${x.needs ? "it needs that step's work" : x.files.slice(0, 3).join(', ')})`).join(', ')}`;

/** The queued builds the pipeline may start now in one lane, in queue order. */
export function take(doc: Doc, lane = 'live', limit = 1): Item[] {
  const c = control(doc, lane);
  return pick(doc, lane, c.room, c.emergencyRoom ?? c.room, limit)[0];
}

/** Pause or resume one lane. Builds already started carry on reporting; pausing one lane never touches the other. */
export function setPaused(doc: Doc, paused: boolean, o: { by?: string; why?: string; lane?: unknown } = {}): Rec {
  const stamp = { paused: !!paused, why: text(o.why, 400), by: text(o.by, 120), at: now() };
  if (laneName(o.lane) === 'test') {
    doc.laneControl = { ...(doc.laneControl ?? {}), test: stamp };
    return control(doc, 'test');
  }
  doc.control = { ...normControl(doc.control), ...stamp };
  return control(doc);
}

/** The live queue's limit: {limit, default, min, max, choices, log, count, full, room}. */
export function queueLimit(doc: Doc): Rec {
  const c = normControl(doc.control);
  const n: number = c.queueLimit ?? QLIMIT;
  const count = queue(doc, 'live').length;
  return { limit: n, default: QLIMIT, min: QLIMIT_MIN, max: QLIMIT_MAX, choices: CONTROL.queueLimit.choices.filter((x) => qlimitValue(x) !== null), log: c.queueLimitLog, count, full: count >= n, room: Math.max(0, n - count) };
}

/* ------------------------------------------------------------------ the step time cap and the loop check
 *
 * A step past the cap is only marked and asked about; no answer = it keeps running. A step is stopped on its own only
 * when the loop check finds it stuck. Stopping is the step's `kill`, which the pipeline reads: it stops the run and
 * reports the step failed, and the step takes its normal fix or retry path.
 *
 * On a running step:  runAt     when this run started
 *                     overtime  { since, asks, askedAt, nextAt, answer: "" | keep | kill, answeredBy, answeredAt }
 *                     watch     { last, repeats, error, errors, progress, progressAt }   what the loop check has seen
 *                     kill      { reason: asked | loop, what, by, at, via }               asked to stop, until it stops
 * On any step:        stuck     { what, at }   stuck in a loop, and what it kept repeating
 */

const KILL_REASONS = ['asked', 'loop'];
const ms = (iso: unknown): number | null => { const n = typeof iso === 'string' && iso ? Date.parse(iso) : NaN; return Number.isNaN(n) ? null : n; };
const iso = (t: number) => new Date(t).toISOString();
const mins = (t: number) => Math.max(0, Math.floor(t / 60000));

/** How long a running step's current run has gone (ms). */
export function ranFor(st: Step, atMs: number | null = null): number {
  const start = ms(st.runAt) ?? ms(st.updatedAt);
  const t = atMs ?? Date.now();
  return Math.max(0, t - (start ?? t));
}

/** Every running step past the step time cap (or already marked over time). */
export function overTime(doc: Doc, atMs: number | null = null): Rec[] {
  const cap: number = normControl(doc.control).stepCap ?? STEP_CAP;
  const out: Rec[] = [];
  for (const it of doc.items as Item[]) {
    if (!IN_PIPELINE.has(it.status)) continue;
    runSteps(it).forEach((st, i) => {
      if (st.status === 'running' && (isObj(st.overtime) || ranFor(st, atMs) >= cap * 60000)) {
        const ot: Rec = st.overtime ?? {};
        out.push({ id: it.id, title: it.title, step: st.id, n: i + 1, stepTitle: st.title || '', runAt: st.runAt || st.updatedAt || '', minutes: mins(ranFor(st, atMs)), cap,
          asks: Number(ot.asks) || 0, askedAt: ot.askedAt || '', answer: ot.answer || '', ...(isObj(st.kill) ? { kill: st.kill } : {}) });
      }
    });
  }
  return out;
}

/** The step time cap: {minutes, default, min, max, choices, log, over}. */
export function stepCap(doc: Doc): Rec {
  const c = normControl(doc.control);
  return { minutes: c.stepCap ?? STEP_CAP, default: STEP_CAP, min: STEP_CAP_MIN, max: STEP_CAP_MAX, choices: CONTROL.stepCap.choices.filter((x) => stepCapValue(x) !== null), log: c.stepCapLog, over: overTime(doc) };
}

/** The loop check's limits: {repeats, errors, stallMinutes, limits, log, stuck}. */
export function loopCheck(doc: Doc): Rec {
  const c = normControl(doc.control);
  const vals = Object.fromEntries(LOOP_KEYS.map((k) => [k, c.loopCheck[k] ?? LOOP[k]]));
  const limits = Object.fromEntries(LOOP_KEYS.map((k) => [k, { label: LOOP_CFG[k]!.label, default: LOOP[k], min: LOOP_CFG[k]!.min, max: LOOP_CFG[k]!.max, choices: LOOP_CFG[k]!.choices.filter((x) => loopValue(k, x) !== null) }]));
  const stuck = (doc.items as Item[]).flatMap((it) => runSteps(it).map((st, i) => (isObj(st.stuck) ? { id: it.id, title: it.title, step: st.id, n: i + 1, stepTitle: st.title, ...st.stuck } : null)).filter(Boolean));
  return { ...vals, limits, log: c.loopCheckLog, stuck };
}

function notify(doc: Doc, kind: string, it: Item, st: Step, extra: Rec = {}): void {
  const n = runSteps(it).findIndex((x) => x.id === st.id) + 1;
  (doc._notify ??= []).push({ kind, id: it.id, title: it.title, step: st.id, n, stepTitle: st.title || '', ...extra });
}

function runningStep(doc: Doc, ref: unknown, step: unknown): [Item, Step, number] {
  const it = find(doc, ref);
  const [i, st] = findStep(it, step, runSteps(it));
  if (!IN_PIPELINE.has(it.status) || st.status !== 'running') throw new Refused(`step ${i + 1} of ${q(it.title)} isn't running`, 'conflict');
  return [it, st, i + 1];
}

/** Ask the pipeline to stop one running step: the step's `kill`. Refused when it is not running or already stopping. */
export function stepKill(doc: Doc, ref: unknown, step: unknown, o: { by?: string; why?: string; via?: string; reason?: string; what?: string } = {}): Item {
  const [it, st, n] = runningStep(doc, ref, step);
  if (isObj(st.kill)) throw new Refused(`step ${n} of ${q(it.title)} is already being stopped (asked by ${st.kill.by || 'someone'} at ${st.kill.at})`, 'conflict');
  const at = now();
  const reason = KILL_REASONS.includes(o.reason ?? '') ? o.reason! : 'asked';
  const by = o.by ?? '';
  st.kill = { reason, what: text(o.what || o.why, 400), by: text(by, 120), at, via: text(o.via, 40) };
  if (reason === 'asked' && isObj(st.overtime)) st.overtime = { ...st.overtime, answer: 'kill', answeredBy: text(by, 120), answeredAt: at };
  const m = mins(ranFor(st));
  const say = reason === 'loop' ? `step ${n} (${st.title}) stopped: stuck in a loop: ${text(o.what, 300)}` : `step ${n} (${st.title}) asked to stop after ${m} min${o.why ? `: ${text(o.why, 300)}` : ''}`;
  history(it, it.status, it.status, by, say);
  log(doc, it, 'step', say, by, { id: st.id, kill: reason });
  notify(doc, 'kill', it, st, { reason, what: text(o.what || o.why, 400), minutes: m, by: text(by, 120) });
  touch(it);
  return it;
}

/** Keep going: let a step that is over its time cap run, and ask again after another cap's worth of time. */
export function stepKeep(doc: Doc, ref: unknown, step: unknown, o: { by?: string } = {}): Item {
  const [it, st, n] = runningStep(doc, ref, step);
  const cap: number = normControl(doc.control).stepCap ?? STEP_CAP;
  if (ranFor(st) < cap * 60000 && !isObj(st.overtime)) throw new Refused(`step ${n} of ${q(it.title)} has run ${mins(ranFor(st))} min, under the ${cap} min cap: nothing to keep going`, 'conflict');
  if (isObj(st.kill)) throw new Refused(`step ${n} of ${q(it.title)} is already being stopped`, 'conflict');
  const at = now();
  const ot: Rec = isObj(st.overtime) ? st.overtime : { since: at, asks: 0 };
  st.overtime = { ...ot, answer: 'keep', answeredBy: text(o.by, 120), answeredAt: at, nextAt: iso(Date.parse(at) + cap * 60000) };
  const say = `step ${n} (${st.title}) over its ${cap} min cap: keep going (asked again in ${cap} min)`;
  history(it, it.status, it.status, o.by ?? '', say);
  log(doc, it, 'step', say, o.by ?? '', { id: st.id, overtime: 'keep' });
  touch(it);
  return it;
}

function loopStop(doc: Doc, it: Item, st: Step, what: string, by = 'loop check'): void {
  if (isObj(st.kill)) return;
  st.stuck = { what: text(what, 400), at: now() };
  stepKill(doc, it.id, st.id, { by, reason: 'loop', what, via: 'loop check' });
  doc._notify[doc._notify.length - 1].kind = 'loop';
}

function progressKey(p: unknown): string {
  if (isObj(p)) return JSON.stringify(Object.fromEntries(Object.keys(p).sort().filter((k) => ['files', 'commits', 'sha', 'changed'].includes(k)).map((k) => [k, p[k]]))).slice(0, 400);
  return blank(p) ? '' : text(p, 400);
}

/** What one step report means for the time cap and the loop check (called for every step in a report). */
function stepWatch(doc: Doc, it: Item, st: Step, sr: Rec, was: string, at: string): void {
  if (st.status === 'running' && was !== 'running') {
    st.runAt = at;
    st.watch = { last: '', repeats: 0, error: '', errors: 0, progress: '', progressAt: at };
    for (const k of ['overtime', 'kill', 'stuck']) delete st[k];
  }
  if (st.status !== 'running') {
    if (isObj(st.kill) && was === 'running') history(it, it.status, it.status, 'pipeline', `step ${runSteps(it).indexOf(st) + 1} (${st.title}) stopped (${st.status})`);
    for (const k of ['overtime', 'kill', 'watch']) delete st[k];
    return;
  }
  const w: Rec = isObj(st.watch) ? st.watch : { last: '', repeats: 0, error: '', errors: 0, progress: '', progressAt: st.runAt || at };
  const lim = { ...LOOP, ...normControl(doc.control).loopCheck };
  const pk = progressKey(sr.progress);
  if (pk && pk !== w.progress) Object.assign(w, { progress: pk, progressAt: at, repeats: 0, errors: 0, last: '', error: '' }); // real progress
  const act = words(text(sr.doing, 400)).join(' '); // only what the pipeline says it is doing (a re-sent result is no loop)
  if (act) { w.repeats = act === w.last ? (Number(w.repeats) || 0) + 1 : 1; w.last = act; }
  const err = words(text(sr.error, 400)).join(' ');
  if (err) { w.errors = err === w.error ? (Number(w.errors) || 0) + 1 : 1; w.error = err; }
  st.watch = w;
  if (w.repeats >= lim.repeats!) loopStop(doc, it, st, `kept doing the same thing ${w.repeats} times in a row: ${w.last}`);
  else if (w.errors >= lim.errors!) loopStop(doc, it, st, `hit the same error ${w.errors} times: ${w.error}`);
}

/**
 * The clock's pass over every running step: a step with no real progress for the loop check's stallMinutes is stopped
 * as stuck in a loop (only a run whose reports carry `progress`); a step past the step time cap is marked over time
 * and Brett is asked. Never stops a step for being over time. Returns what it did.
 */
export function timeCheck(doc: Doc, at = ''): Rec[] {
  const when = at || now();
  const t = ms(when) ?? Date.now();
  const c = normControl(doc.control);
  const cap: number = c.stepCap ?? STEP_CAP;
  const stall: number = c.loopCheck.stallMinutes ?? LOOP.stallMinutes;
  const before = (doc._notify ?? []).length;
  for (const it of doc.items as Item[]) {
    if (!IN_PIPELINE.has(it.status)) continue;
    for (const st of runSteps(it)) {
      if (st.status !== 'running' || isObj(st.kill)) continue;
      const w: Rec = isObj(st.watch) ? st.watch : {};
      const quiet = w.progress ? t - (ms(w.progressAt) ?? t) : 0;
      if (quiet >= stall * 60000) { loopStop(doc, it, st, `no real progress (no new file changes or commits) for ${mins(quiet)} min`); continue; }
      const ran = ranFor(st, t);
      if (ran < cap * 60000) continue;
      const ot: Rec | null = isObj(st.overtime) ? st.overtime : null;
      if (ot && (ms(ot.nextAt) ?? 0) > t) continue;
      const asks = (Number(ot?.asks) || 0) + 1;
      st.overtime = { ...(ot ?? { since: when }), asks, askedAt: when, nextAt: iso(t + cap * 60000), answer: '' };
      const n = runSteps(it).indexOf(st) + 1;
      const say = `step ${n} (${st.title}) over its time cap: running ${mins(ran)} min of ${cap}${asks > 1 ? ` (asked ${asks} times)` : ''}`;
      history(it, it.status, it.status, 'time cap', say);
      log(doc, it, 'step', say, 'time cap', { id: st.id, overtime: asks });
      notify(doc, 'ask', it, st, { minutes: mins(ran), cap, asks });
      touch(it);
    }
  }
  return (doc._notify ?? []).slice(before);
}

/** Every running step asked to stop (what the pipeline must stop now). */
export const kills = (doc: Doc): Rec[] => (doc.items as Item[]).filter((it) => IN_PIPELINE.has(it.status))
  .flatMap((it) => runSteps(it).map((st, i) => (st.status === 'running' && isObj(st.kill) ? { id: it.id, title: it.title, step: st.id, n: i + 1, stepTitle: st.title || '', ...st.kill } : null)).filter(Boolean)) as Rec[];

/* ------------------------------------------------------------------ the pipeline's side: what it reports */

const SPLIT_LINES_MAX = 120;
const SPLIT_LINE_MAX = 300;

/** A report's split log ({how, lines}), cleaned, or null. */
function splitOf(report: Rec): Rec | null {
  const sp = report.split;
  if (!isObj(sp)) return null;
  return { how: text(sp.how, 40), lines: (Array.isArray(sp.lines) ? sp.lines : []).filter((x) => typeof x === 'string').map((x) => text(x, SPLIT_LINE_MAX)).slice(0, SPLIT_LINES_MAX) };
}
const splitLogText = (split: Rec | null): string => (split?.lines?.length ? text(`\nSplit log:\n${split.lines.join('\n')}`, 6000) : '');

/**
 * One report from the pipeline: a status change, step results, CI, PRs, merges.
 *
 *   { id, status?, note?, branch?, pr?: { number, url, base?, stackedOn?, state? }, ci?: { state, url? },
 *     steps?: [ { id, status, result?, files?, filesFrom?, after?, splitModel?, splitModelWhy?, doing?, error?, progress? } ],
 *     split?: { how, lines }, fixPr?: { number, url, touches, state? }, merged?: { sha?, at? }, stopped?: {…},
 *     clash?: { step, state: again | in | failed, again, files?, with?, kind?, kept?, costS?, tookS?, text } }
 *
 * A step's `beyond` = the files it changed beyond the splitter's forecast (kept on the step; index.ts keeps them for
 * the next split of a similar step, forecast.ts). A step's `splitModel` (fable | opus) and `splitModelWhy` (one line)
 * = the model the splitter picked for it while splitting: what it runs on unless a model was set by hand. `clash` = two steps that ran side by side changed the same file and
 * could not be put together: a line in the build's history, in plain words (PIPELINE.md §8).
 */
export function pipelineReport(doc: Doc, report: unknown, by = 'pipeline'): Item {
  if (!isObj(report)) throw new Refused('a report is an object', 'invalid');
  const it = find(doc, report.id);
  const srs: Rec[] = (Array.isArray(report.steps) ? report.steps : []).filter(isObj);
  const starting: string[] = srs.filter((sr) => sr.status === 'running' && runSteps(it).find((s) => s.id === sr.id)?.status !== 'running').map((sr) => sr.id);
  if (starting.length) { // a step run starts only in a free step slot
    const sl = stepSlots(doc, it.id);
    if (starting.length > sl.free) throw new Refused(`every step slot is taken (${sl.used} of ${sl.total} step runs going); step ${starting.join(', ')} of ${q(it.title)} starts once a slot is free`, 'conflict');
    if (starting.length > sl.freeFor) {
      throw new Refused(`${SLOTS_AHEAD} (${sl.free} free, ${sl.reserved} kept for ${(sl.ahead as Rec[]).slice(0, 3).map((a) => `${q(a.title)} (${a.due})`).join(', ')}); step ${starting.join(', ')} of ${q(it.title)} starts once a slot is left over`, 'conflict');
    }
    const listed: Record<string, unknown> = Object.fromEntries(srs.filter((sr) => Array.isArray(sr.files)).map((sr) => [sr.id, sr.files]));
    const w = stepWaits(doc, it.id, starting, listed);
    if (w.length) throw new Refused(`${FILES_TAKEN}: ${w.map(waitsText).join('; ')}`, 'conflict');
  }
  const at = now();
  const b: Rec = { ...(it.build ?? {}) };
  const to: string | undefined = report.status || undefined;
  let moved: [string, string] | null = null;
  if (to && STOP_TO.includes(to)) { // a build asked to stop, stopped and cleared by the pipeline
    if (!(it.stop && it.stop.to === to && IN_PIPELINE.has(it.status))) throw new Refused(`the pipeline can't move ${q(it.title)} to ${to}: only a build asked to stop (recall) goes back, to where it was asked`, 'conflict');
    return stopped(doc, it, report, by);
  }
  if (to && it.stop && to !== 'failed') throw new Refused(`${q(it.title)} is being stopped (recall to ${it.stop.to}): the pipeline only reports it stopped (status ${it.stop.to}) or failed now`, 'conflict');
  if (to) {
    const from: string = it.status;
    if (!(PIPELINE_MOVES[from] ?? []).includes(to)) throw new Refused(`the pipeline can't move ${q(it.title)} from ${from} to ${to} (allowed: ${(PIPELINE_MOVES[from] ?? []).join(', ') || 'none'})`, 'conflict');
    const lane = laneOf(it);
    if (lane === 'test' && to === 'landing' && !it.testLand) throw new Refused(`${q(it.title)} is a test-lane build: it never lands on main (built is its end; send it with land: true to land it)`, 'conflict');
    if (!IN_PIPELINE.has(from) && STARTS.has(to)) {
      const c = control(doc, lane);
      const where = lane === 'test' ? 'the test lane' : 'the pipeline';
      if (c.paused) throw new Refused(`${where} is paused${c.why ? `: ${c.why}` : ''}; ${q(it.title)} can't start until it is resumed`, 'conflict');
      if (c.room <= 0) {
        if (!(it.emergency && (c.emergencyRoom ?? 0) > 0)) throw new Refused(`${where} is full (${c.active} of ${c.cap} builds running); ${q(it.title)} can't start yet`, 'conflict');
        it.emergencyLane = true; // every slot full: an emergency send starts at once in the emergency lane
      }
      const cl = lands(it) && !it.emergency && filesOf(it).size ? clash(filesOf(it), holders(doc, it.id)) : [];
      if (cl.length) throw new Refused(`${q(it.title)} touches the same files as ${cl.map((c2) => `${q(c2.title)} (${c2.files.slice(0, 3).join(', ')})`).join(', ')}, which is in the pipeline; it starts once that build is over`, 'conflict');
    }
    it.status = to; it.statusAt = at;
    if ((to === 'splitting' || to === 'building') && !it.startedAt) it.startedAt = at;
    if (to === 'landed' || to === 'failed' || endsOf(it).has(to)) it.finishedAt = at;
    if (!IN_PIPELINE.has(to)) { it.emergencyLane = false; delete it.stop; }
    const sp = splitOf(report);
    history(it, from, to, by, (text(report.note, 400) || `pipeline: ${to}`) + splitLogText(sp ? { ...sp, lines: [...sp.lines, ...modelLines(it)] } : null));
    moved = [from, to];
  }
  if (report.design !== undefined && report.design !== null) applyDesign(it, b, report.design, at, by);
  if (report.branch) b.branch = text(report.branch, 200);
  if (report.noRounds === true && it.status === 'splitting') b.noRounds = true; // the host starts it with no rounds; a build already building keeps its rounds
  if (isObj(report.pr)) {
    const pr = report.pr;
    b.pr = Object.fromEntries(['number', 'url', 'base', 'stackedOn', 'state'].filter((k) => !blank(pr[k])).map((k) => [k, pr[k]]));
    if (Number.isInteger(pr.number)) it.pr = pr.number;
  }
  if (isObj(report.ci)) b.ci = { state: text(report.ci.state, 40), url: text(report.ci.url, 400), at };
  if (isObj(report.fixPr)) {
    const fx = report.fixPr;
    const num: number | null = Number.isInteger(fx.number) ? fx.number : null; // no number = an abandoned attempt, never merged with another
    const known: Rec[] = (b.fixPrs ?? []).filter((x: Rec) => num === null || x.number !== num);
    if (known.length >= control(doc, laneOf(it)).fixCap) throw new Refused(`${q(it.title)} already had ${known.length} fix PRs (the cap); report it failed instead`, 'conflict');
    const touches: string[] = (Array.isArray(fx.touches) ? fx.touches : []).map(String);
    b.fixPrs = [...known, { number: num, url: text(fx.url, 400), state: text(fx.state || 'open', 40), touches, retest: retestSteps(runSteps(it), touches).map((s) => s.id), at }];
  }
  if (isObj(report.merged)) b.merged = { sha: text(report.merged.sha, 80), at: report.merged.at || at };
  if (splitOf(report)) b.split = { at, by: text(by, 120), ...splitOf(report) };
  for (const sr of srs) {
    const [, st] = findStep(it, sr.id, runSteps(it));
    if (!STEP_STATUSES.includes(sr.status)) throw new Refused(`step status is one of ${STEP_STATUSES.join(', ')}`, 'invalid');
    const was: string = st.status;
    st.status = sr.status; st.done = sr.status === 'done';
    if ('result' in sr) st.result = text(sr.result, 4000);
    if ('files' in sr) st.files = filesOfList(sr.files);
    if (Array.isArray(sr.beyond)) st.beyond = filesOfList(sr.beyond, false).slice(0, 40);
    if (sr.filesFrom === 'plan' || sr.filesFrom === 'splitter') st.filesFrom = sr.filesFrom;
    if ('splitModel' in sr) Object.assign(st, splitPick(sr.splitModel, sr.splitModelWhy)); // the splitter's pick: it runs unless a person set one
    if ('after' in sr) st.after = afterOf(sr.after).filter((x) => x !== st.id);
    st.updatedAt = at;
    stepWatch(doc, it, st, sr, was, at);
  }
  if (splitOf(report) || (moved && moved[1] === 'splitting')) { // the split: the model each step runs on, and why
    splitModels(it, b, at, by);
    delete b.resplit; // a fresh split from the pipeline's splitter answers a re-split asked before it
  }
  if (report.note) b.pipeline = { ...(b.pipeline ?? {}), note: text(report.note, 400), at };
  if (report.moved !== undefined && report.moved !== null) takeMoved(doc, it, report.moved, by, text(report.branch ?? b.branch, 200)); // steps that left for a sub build: each entry once
  keepPieces(it, !IN_PIPELINE.has(it.status) || endsOf(it).has(it.status)); // a copy of the pieces as the host last reported them
  const cl = clashOf(it, report);
  if (cl) { // two steps changed the same file anyway: kept on the build, and a line of its history in plain words
    b.clashes = [...(Array.isArray(b.clashes) ? b.clashes : []), { at, ...cl }].slice(-CLASHES_MAX);
    history(it, it.status, it.status, by, clashLine(it, cl));
  }
  logReport(doc, it, report, srs, by);
  if (moved) log(doc, it, 'status', text(report.note, 400) || `pipeline: ${to}`, by, { from: moved[0], to: moved[1] }, { state: endsOf(it).has(to!) ? to! : '' });
  it.build = b;
  touch(it);
  if (moved && parentLanded(it)) queueAtLanding(doc, it); // its sub builds Brett already gave his word for start from main now
  return it;
}

const DESIGN_STEPS_MAX = 60;

/**
 * The build steps the pipeline's splitter made from the whole plan (`report.design`):
 *
 *   { steps: [ { id, title, text, files?, after?: [ids of earlier build steps], why?, minutes?, covers: [planning step ids],
 *                modelPick?, splitModel?, splitModelWhy?, checks? } ], slots?, by? }
 *
 * They are kept beside the plan's own steps (`item.buildSteps`; `item.steps` stays as it was written) and are what
 * runs from then on. Each gets an id of its own here (the id it was reported under is kept as `ref`; `after` is
 * turned into the new ids). Taken only while the build is splitting and none of its steps has started; every planning
 * step must be covered by a build step, and a build step covers only steps of this plan. Anything else is refused and
 * nothing changes.
 */
function applyDesign(it: Item, b: Rec, design: unknown, at: string, by: string): void {
  const no = (why: string, code = 'invalid') => new Refused(`the build steps of ${q(it.title)} were not taken: ${why}`, code);
  if (!isObj(design)) throw no('design is an object: { steps: [ … ] }');
  if (it.status !== 'splitting') throw no(`the splitter makes them while the build is splitting, and it is ${STATUS[it.status]!.label.toLowerCase()}`, 'conflict');
  if (runSteps(it).some((st) => (st.status || 'todo') !== 'todo')) throw no('a step has already started', 'conflict');
  const rows: Rec[] = (Array.isArray(design.steps) ? design.steps : []).filter(isObj);
  if (!rows.length) throw no('it lists no steps');
  if (rows.length > DESIGN_STEPS_MAX) throw no(`at most ${DESIGN_STEPS_MAX} build steps, not ${rows.length}`);
  const plan: Step[] = it.steps;
  const planIds = new Set(plan.map((p) => p.id as string));
  const refs = rows.map((r, i) => text(r.id ?? r.ref, 80).trim() || `s${i + 1}`);
  if (new Set(refs).size !== refs.length) throw no('two build steps have the same id');
  const taken = new Set<string>(planIds);
  const ids = refs.map(() => { let id = newId('s'); while (taken.has(id)) id = newId('s'); taken.add(id); return id; });
  const covered = new Set<string>();
  const made = rows.map((r, i) => {
    const n = i + 1;
    if (!text(r.title, TITLE_MAX).trim()) throw no(`build step ${n} has no title`);
    const covers = coversOf(r.covers);
    const strange = covers.filter((c) => !planIds.has(c));
    if (strange.length) throw no(`build step ${n} covers ${q(strange[0])}, which is not a step of this plan`);
    if (!covers.length) throw no(`build step ${n} does not say which of the plan's steps it covers`);
    covers.forEach((c) => covered.add(c));
    const after = afterOf(r.after).map((a) => {
      const j = refs.indexOf(a);
      if (j < 0 || j >= i) throw no(`build step ${n} waits for ${q(a)}, which is not a build step before it`);
      return ids[j]!;
    });
    const pick = typeof r.modelPick === 'string' && MODELS.includes(r.modelPick) && r.modelPick !== it.model ? r.modelPick : ''; // the whole build's pick stays the build's
    return normBuildStep({
      id: ids[i], ref: refs[i], title: r.title, text: r.text, files: r.files, after, covers, minutes: r.minutes, waitWhy: r.why ?? r.waitWhy,
      model: pick, splitModel: r.splitModel, splitModelWhy: r.splitModelWhy, checks: r.checks, status: 'todo', createdAt: at, updatedAt: at,
    });
  });
  const lost = plan.filter((p) => !covered.has(p.id));
  if (lost.length) throw no(`${lost.length === 1 ? 'step' : 'steps'} ${lost.slice(0, 5).map((p) => `${plan.indexOf(p) + 1} (${text(p.title, 60)})`).join(', ')} of the plan ${lost.length === 1 ? 'is' : 'are'} covered by no build step (nothing in the plan may be dropped)`);
  it.buildSteps = made;
  const slots = Math.trunc(Number(design.slots));
  b.design = { at, by: text(by, 120), steps: made.length, from: plan.length, ...(Number.isFinite(slots) && slots > 0 ? { slots: Math.min(slots, SLOTS_MAX) } : {}) };
  history(it, it.status, it.status, by, `the splitter made ${made.length} build step${made.length === 1 ? '' : 's'} from the plan's ${plan.length} step${plan.length === 1 ? '' : 's'}; the plan is kept as it was written`);
}

/**
 * What the splitter made of a build, for its row: {made, from, atOnce, slots, groups, at, by, covers}, or null for a
 * plan that was not designed (not split yet, split the old way, or running since before build steps were kept).
 * `atOnce` = how many of the build steps start at once (the first group, and never more than the slots it was cut
 * for); `covers` = for every planning step, in the plan's order, the numbers of the build steps that do its work.
 */
export function designView(it: Rec): Rec | null {
  if (!designed(it)) return null;
  const steps: Step[] = it.buildSteps;
  const d: Rec = isObj(it.build?.design) ? it.build.design : {};
  const groups = parallelGroups(steps, inRounds(it));
  const slots = Number(d.slots) || 0;
  const first = groups[0]?.length ?? 0;
  const plan: Step[] = it.steps ?? [];
  return {
    made: steps.length, from: Number(d.from) || plan.length, atOnce: slots ? Math.min(first, slots) : first, slots, groups: groups.length, at: d.at ?? '', by: d.by ?? '',
    covers: plan.map((p, i) => {
      const by = steps.map((st, j) => ((st.covers ?? []).includes(p.id) ? j + 1 : 0)).filter(Boolean);
      const sts = by.map((n) => steps[n - 1]!);
      return { id: p.id, n: i + 1, title: p.title, by, done: sts.filter((st) => st.status === 'done').length, status: planStatus(sts) };
    }),
  };
}

/** A planning step's state, read from the build steps that do its work (the planning step itself is never changed). */
function planStatus(sts: Step[]): string {
  if (!sts.length) return 'todo';
  if (sts.some((st) => st.status === 'failed')) return 'failed';
  if (sts.some((st) => st.status === 'running')) return 'running';
  if (sts.every((st) => st.status === 'done' || st.status === 'skipped')) return sts.some((st) => st.status === 'done') ? 'done' : 'skipped';
  return sts.some((st) => st.status === 'done') ? 'running' : 'todo';
}

/** The words for a build's row: "5 build steps from 3, 3 start at once". "" for a plan that was not designed. */
export function designSaid(it: Rec): string {
  const d = designView(it);
  return d ? `${d.made} build step${d.made === 1 ? '' : 's'} from ${d.from}, ${d.atOnce} start${d.atOnce === 1 ? 's' : ''} at once` : '';
}

/** The parts of a report on a test build beyond its status move, as test-log events. */
function logReport(doc: Doc, it: Item, report: Rec, srs: Rec[], by: string): void {
  const keep = (o: Rec, keys: string[]) => Object.fromEntries(keys.filter((k) => !blank(o[k])).map((k) => [k, o[k]]));
  for (const sr of srs) log(doc, it, 'step', `step ${sr.id}: ${sr.status}${sr.result ? `: ${text(sr.result, 300)}` : ''}`, by, keep(sr, ['id', 'status', 'files']));
  if (isObj(report.pr)) log(doc, it, 'pr', `PR #${report.pr.number}`, by, keep(report.pr, ['number', 'url', 'base', 'state']));
  if (isObj(report.ci)) log(doc, it, 'ci', `CI ${report.ci.state}`, by, keep(report.ci, ['state', 'url']));
  if (isObj(report.fixPr)) {
    const fx = report.fixPr;
    log(doc, it, 'fix', Number.isInteger(fx.number) ? `fix PR #${fx.number} ${fx.state || 'open'}` : `fix attempt ${fx.state || 'abandoned'}`, by, keep(fx, ['number', 'url', 'state', 'touches']));
  }
  if (isObj(report.merged)) log(doc, it, 'merged', 'merged', by, { sha: text(report.merged.sha, 80) });
  const cl = clashOf(it, report);
  if (cl) log(doc, it, 'clash', cl.text || clashLine(it, cl), by, keep(cl, ['step', 'state', 'again', 'files', 'with', 'costS', 'tookS']));
  if (report.note && !report.status) log(doc, it, 'note', text(report.note, 400), by);
}

const CLASHES_MAX = 50;
const CLASH_STATES = ['again', 'in', 'failed'];

/** A report's clash ({ step, state, again, files, with, kind, kept, costS, tookS, text }), cleaned, or null. */
function clashOf(it: Item, report: Rec): Rec | null {
  const c = report.clash;
  if (!isObj(c) || !runSteps(it).some((s) => s.id === c.step) || !CLASH_STATES.includes(c.state)) return null;
  const secs = (v: unknown): number => Math.max(0, Math.round(Number(v) || 0));
  return {
    step: c.step, state: c.state, again: clampInt(Number(c.again) || 0, 0, 99), kind: text(c.kind, 20), kept: text(c.kept, 80),
    files: filesOfList(c.files, false).slice(0, 20), with: afterOf(c.with), costS: secs(c.costS), tookS: secs(c.tookS), text: text(c.text, 1000),
  };
}

/** A clash as one short line of the build's history: what clashed, which step is kept, which runs again, the cost in time. */
export function clashLine(it: Item, c: Rec): string {
  const num = (id: string): string => `step ${runSteps(it).findIndex((s) => s.id === id) + 1}`;
  const mins = (s: number): string => (s < 60 ? 'under a minute' : `${Math.round(s / 60)} min`);
  const files: string = (c.files as string[]).slice(0, 2).join(', ') + ((c.files as string[]).length > 2 ? ` and ${(c.files as string[]).length - 2} more` : '');
  const first: string = (c.with as string[]).map(num).join(' and ') || 'the work already in';
  if (c.state === 'in') return text(`Clash settled: ${num(c.step)} ran again and is in. The re-run took ${mins(c.tookS)} (${c.again} after a clash, not counted as a try).`, 400);
  if (c.state === 'failed') return text(`Clash: ${num(c.step)} failed after ${c.again} re-runs, still clashing with ${first}${files ? ` in ${files}` : ''}. Nothing was overwritten; its work is kept.`, 400);
  return text(`Clash in ${files}: ${num(c.step)} runs again on top of ${first}, which finished first and is kept. Cost: ${mins(c.costS)} to do again (re-run ${c.again}, not a try).`, 400);
}

/** Two listed paths meet: the same file, or one is a folder (ends in '/') the other is in. */
const meets = (a: string, b: string) => a === b || (a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b));

/**
 * The status and notes files every step writes: the shared logs, the generated tracker, and the folders whose files each
 * have a name of their own. They are no step's files: a step writes its lines in a notes file of its own and the
 * pipeline brings them together once, so two steps (or two builds) that list one never wait for each other over it.
 */
const NOTES_FILES: readonly string[] = ['_claude/THREADS.md', '_claude/memory/STATUS.md', '_claude/memory/decisions.md', 'tracker.json'];
const NOTES_DIRS: readonly string[] = ['changes/', 'sessions/', '_claude/builds/notes/'];
export const isNotes = (p: string): boolean => NOTES_FILES.includes(p) || NOTES_DIRS.some((d) => p.startsWith(d) || `${p}/` === d);

/** The entries of `a` that meet an entry of `b`. Empty = the two touch nothing in common. Status and notes files never meet. */
export function common(a: Iterable<string>, b: Iterable<string>): Set<string> {
  const bs = [...b].filter((y) => !isNotes(y));
  const out = new Set<string>();
  for (const x of a) if (!isNotes(x) && bs.some((y) => meets(x, y))) out.add(x);
  return out;
}

/**
 * Steps put together by `after` alone: a step is in the first group unless it lists `after`, and then it is in the
 * group after the last one holding a step it waits for. Files play no part inside one build: two steps that list the
 * same file share a group, and a step that lists no files does not run alone (the pipeline gives each side-by-side step
 * a worktree of its own and brings them together). The groups are how deep a step sits, not rounds: a step starts as
 * soon as its own `after` steps are done or skipped (`dueSteps`), whatever else in an earlier group still runs.
 * `rounds` = the old way, for a build still in rounds (`inRounds`).
 */
export function parallelGroups(steps: Step[], rounds = false): string[][] {
  if (rounds) return roundGroups(steps);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const depth = new Map<string, number>();
  const going = new Set<string>();
  const at = (st: Step): number => {
    if (depth.has(st.id)) return depth.get(st.id)!;
    if (going.has(st.id)) return -1; // a ring of `after`: the step that closes it is not counted
    going.add(st.id);
    const d = Math.max(-1, ...((st.after ?? []) as string[]).filter((a) => a !== st.id && byId.has(a)).map((a) => at(byId.get(a)!))) + 1;
    going.delete(st.id);
    depth.set(st.id, d);
    return d;
  };
  const groups: string[][] = [];
  for (const st of steps) (groups[at(st)] ??= []).push(st.id);
  return groups.filter(Boolean);
}

/**
 * The rounds a build ran in before the rule "no rounds" (kept for a build still in rounds, `inRounds`). Steps split into groups that can run side by side: two steps that touch the same file never share a group (and keep
 * their order across groups). A folder listed (ending in '/') meets every file in it. A step with no files listed runs
 * alone. A step that lists `after` goes in a group after every group holding one of them.
 */
function roundGroups(steps: Step[]): string[][] {
  const groups: Array<{ files: Set<string>; ids: string[] }> = [];
  const placed = new Map<string, number>();
  for (const st of steps) {
    const files = new Set<string>(st.files ?? []);
    const need = Math.max(-1, ...((st.after ?? []) as string[]).filter((a) => placed.has(a)).map((a) => placed.get(a)!)) + 1;
    if (!files.size) {
      groups.push({ files: new Set(['*']), ids: [st.id] });
      placed.set(st.id, groups.length - 1);
      continue;
    }
    const floor = Math.max(need - 1, ...groups.map((g, n) => (g.files.has('*') || common(g.files, files).size ? n : -1))) + 1;
    let put = false;
    for (let n = floor; n < groups.length; n++) {
      const g = groups[n]!;
      if (!g.files.has('*') && !common(g.files, files).size) {
        for (const f of files) g.files.add(f);
        g.ids.push(st.id);
        placed.set(st.id, n);
        put = true;
        break;
      }
    }
    if (!put) { groups.push({ files, ids: [st.id] }); placed.set(st.id, groups.length - 1); }
  }
  return groups.map((g) => g.ids);
}

/**
 * Why a step that has not started waits, in one plain line: the step in its `after` list that is not done or skipped
 * ("Waits for step 2: it needs that step's work"; several: "Waits for steps 1, 2 and 3: it needs their work"). Nothing
 * else holds a step inside one build, so there is no line about a shared file or a step with no files. Steps are
 * numbered in the plan's order, as the steps list shows them. `rounds` = the old lines, for a build still in rounds.
 */
export function waitLines(steps: Step[], rounds = false): Map<string, string> {
  if (rounds) return roundLines(steps);
  const out = new Map<string, string>();
  const byId = new Map(steps.map((s) => [s.id, s]));
  const num = new Map(steps.map((s, i) => [s.id, i + 1]));
  for (const st of steps) {
    if ((st.status || 'todo') !== 'todo') continue;
    const ns = needs(st, byId).map((o) => num.get(o.id)!).sort((a, b) => a - b);
    if (!ns.length) continue;
    const shown = ns.slice(0, 3);
    const list = ns.length > 3 ? `${shown.join(', ')} and ${ns.length - 3} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : `${shown[0]}`;
    out.set(st.id, ns.length === 1 ? `Waits for step ${list}: it needs that step's work` : `Waits for steps ${list}: it needs their work`);
  }
  return out;
}

/**
 * The wait lines of a build still in rounds. Why a step that has not started waits, in one plain line: the step it waits for and the file both change ("Waits for
 * step 2: both change apps/devconsole/desk/dock.mjs"), or that step's work, or that one of the two lists no files and
 * so runs alone. Only steps still to do in a round after the one that is due get a line; steps are numbered in the
 * plan's order, as the steps list shows them. A step waits for the nearest unfinished step that holds it.
 */
function roundLines(steps: Step[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = roundGroups(steps);
  const where = new Map<string, number>();
  groups.forEach((g, n) => g.forEach((id) => where.set(id, n)));
  const num = new Map(steps.map((s, i) => [s.id, i + 1]));
  const open = (s: Step) => s.status !== 'done' && s.status !== 'skipped';
  const due = groups.findIndex((g) => g.some((id) => steps.some((s) => s.id === id && open(s))));
  if (due < 0) return out;
  /** The nearest of some steps: the latest round, then the latest in the plan. */
  const nearest = (list: Step[]): Step | undefined => [...list].sort((a, b) => (where.get(b.id)! - where.get(a.id)!) || (num.get(b.id)! - num.get(a.id)!))[0];
  for (const st of steps) {
    const g = where.get(st.id) ?? 0;
    if ((st.status || 'todo') !== 'todo' || g <= due) continue;
    const before = steps.filter((o) => o.id !== st.id && open(o) && (where.get(o.id) ?? 0) < g);
    if (!before.length) continue;
    const files: string[] = st.files ?? [];
    const sharer = nearest(before.filter((o) => common(files, o.files ?? []).size));
    const needed = nearest(before.filter((o) => ((st.after ?? []) as string[]).includes(o.id)));
    const n = (o: Step) => `step ${num.get(o.id)}`;
    if (sharer && (!needed || (where.get(sharer.id) ?? 0) >= (where.get(needed.id) ?? 0))) {
      const theirs: string[] = sharer.files ?? [];
      const both = [...common(files, theirs)].sort();
      const same = both.filter((f) => !f.endsWith('/') && theirs.includes(f)); // the very same file in both lists
      const folder = both.find((f) => f.endsWith('/')) ?? [...common(theirs, files)].sort().find((f) => f.endsWith('/'));
      const more = same.length > 1 ? ` and ${same.length - 1} more` : '';
      out.set(st.id, same.length ? `Waits for ${n(sharer)}: both change ${same[0]}${more}` : `Waits for ${n(sharer)}: both work in ${folder ?? both[0]}`);
    } else if (needed) out.set(st.id, `Waits for ${n(needed)}: it needs that step's work`);
    else if (!files.length) out.set(st.id, `Waits for ${n(nearest(before)!)}: this step lists no files, so it runs alone`);
    else {
      const alone = nearest(before.filter((o) => !(o.files ?? []).length));
      out.set(st.id, alone ? `Waits for ${n(alone)}: that step lists no files, so it runs alone` : `Waits for ${n(nearest(before)!)}: its round comes first`);
    }
  }
  return out;
}

/** A fix PR retests only the steps whose files it touches (no files listed = it can't tell, so it retests that one). */
export const retestSteps = (steps: Step[], touched: string[]): Step[] => steps.filter((s) => !(s.files ?? []).length || common(touched ?? [], s.files).size);

/* ------------------------------------------------------------------ model assignment
 *
 * A step's `model` and a build's `model` are picks made by hand ("" = none): a pick made by hand always wins. With
 * none the step runs on the model the pipeline's splitter picked for it while splitting (`splitModel`, with its one
 * line why in `splitModelWhy`: Fable's own pick, reported with the split). The word lists read over the step's title
 * and text (adviseModel) are only the fallback, for a step the splitter could not answer for (and what is shown
 * before a build is split). Order: the step's pick, else the build's pick, else the splitter's pick, else the word
 * lists. Every answer says who picked (`source`: step | build = by hand, splitter, auto = the word lists). Never
 * Sonnet or Haiku.
 */

const MODEL_AUTO: readonly string[] = CONTRACT.modelAssignment.auto;
const MODEL_LOCKED: readonly string[] = CONTRACT.modelAssignment.locked;
const MODEL_CLOSED: readonly string[] = CONTRACT.modelAssignment.closed;
const wordRe = (list: readonly string[]) => new RegExp(`(?<![\\w-])(?:${list.join('|')})(?![\\w-])`, 'i');
const FABLE_RE = wordRe(MODEL_POLICY.fableWords);
const OPUS_RE = wordRe(MODEL_POLICY.opusWords);

/** A model as it is said ("Fable 5.2"). */
export const modelLabel = (m: string): string => MODEL_POLICY.labels[m] ?? (m ? m[0]!.toUpperCase() + m.slice(1) : "the splitter's pick");

/** The word lists' pick for one step, with the reason: {model, why, word}. The fallback when the splitter gave none. */
export function adviseModel(step: Rec): { model: string; why: string; word: string } {
  const body = `${step.title ?? ''}\n${step.text ?? ''}${subStepsOf(step).map((u) => `\n${u.title}\n${u.text}`).join('')}`; // its sub-steps are its work too
  const f = body.match(FABLE_RE);
  if (f) return { model: MODEL_POLICY.fable, why: `"${f[0].toLowerCase()}" might need ${modelLabel(MODEL_POLICY.fable)}`, word: f[0].toLowerCase() };
  const o = body.match(OPUS_RE);
  if (o) return { model: MODEL_POLICY.opus, why: `"${o[0].toLowerCase()}" clearly doesn't need ${modelLabel(MODEL_POLICY.fable)}`, word: o[0].toLowerCase() };
  return { model: MODEL_POLICY.unsure, why: `nothing in the step says it is simple work: unsure, so ${modelLabel(MODEL_POLICY.unsure)}`, word: '' };
}

/** Who picked a step's model, in a few words (step rows, the split log): by `source`. */
export const PICKED_BY: Readonly<Record<string, string>> = Object.freeze({
  step: 'set by hand for the step', build: 'set by hand for the build', splitter: 'the splitter picked', auto: 'the word lists picked',
});
export const pickedBy = (source: string): string => PICKED_BY[source] ?? PICKED_BY.auto!;

/**
 * The model one step runs on, who picked it and why: {model, source, why, suggested, suggestedBy, suggestedWhy}.
 * source: step | build (set by hand: always wins), splitter (the splitter's own pick), auto (the word lists: the
 * fallback when the splitter could not answer). `suggested` = what would run with no pick by hand, and who says so
 * (`suggestedBy`: splitter | words).
 */
export function stepModel(it: Rec, st: Rec): { model: string; source: string; why: string; suggested: string; suggestedBy: string; suggestedWhy: string } {
  const a = adviseModel(st);
  const sp = splitPick(st.splitModel, st.splitModelWhy);
  const tail = sp.splitModel ? { suggested: sp.splitModel, suggestedBy: 'splitter', suggestedWhy: sp.splitModelWhy || 'the splitter gave no reason' }
    : { suggested: a.model, suggestedBy: 'words', suggestedWhy: a.why };
  if (st.model) return { model: st.model, source: 'step', why: 'set by hand for this step', ...tail };
  if (it.model) return { model: it.model, source: 'build', why: `the build is set to ${modelLabel(it.model)} by hand`, ...tail };
  if (sp.splitModel) return { model: sp.splitModel, source: 'splitter', why: tail.suggestedWhy, ...tail };
  return { model: a.model, source: 'auto', why: a.why, ...tail };
}

/** The build's own line of the model view. */
export function buildModel(it: Item): Rec {
  const steps: Step[] = modelSteps(it);
  const hi = steps.map((st, i) => (stepModel({}, st).suggested === MODEL_POLICY.fable ? i + 1 : 0)).filter(Boolean);
  const runs: Record<string, number> = {};
  for (const st of steps) { const m = stepModel(it, st).model; runs[m] = (runs[m] ?? 0) + 1; }
  const s = (n: number) => (n === 1 ? '' : 's');
  const why = !steps.length ? 'no steps yet: the splitter picks a model for each step once there are some'
    : hi.length ? `${hi.length} of ${steps.length} step${s(steps.length)} might need ${modelLabel(MODEL_POLICY.fable)} (step${s(hi.length)} ${hi.slice(0, 12).join(', ')}${hi.length > 12 ? '…' : ''}); the rest run on ${modelLabel(MODEL_POLICY.opus)}`
      : `no step needs ${modelLabel(MODEL_POLICY.fable)}: every step runs on ${modelLabel(MODEL_POLICY.opus)}`;
  return { model: it.model || '', source: it.model ? 'build' : 'auto', suggested: '', suggestedWhy: why, runs };
}

/**
 * The split log's model lines: one per step, the model it runs on, who picked it and why. Who: the splitter (its own
 * pick), the word lists (the fallback: the splitter could not answer for the step) or by hand (with what the
 * splitter, or the word lists, would have picked).
 */
export function modelLines(it: Item): string[] {
  return runSteps(it).map((st, i) => {
    const m = stepModel(it, st);
    const who = m.source === 'splitter' ? 'the splitter picked' : m.source === 'auto' ? 'the word lists picked, the splitter could not answer' : 'by hand';
    const other = m.suggestedBy === 'splitter' ? "the splitter's pick" : "the word lists' pick";
    const tail = m.source === 'splitter' || m.source === 'auto' ? m.why : `${m.why}; ${other} was ${modelLabel(m.suggested)}: ${m.suggestedWhy}`;
    return text(`step ${i + 1} model: ${modelLabel(m.model)} (${who}: ${tail})`, SPLIT_LINE_MAX);
  });
}

/** Whether the pipeline's splitter has been over this build. */
export const wasSplit = (it: Item): boolean => !!it.build?.split || IN_PIPELINE.has(it.status);

/** Put every step's model (and why) on the build's split record; `again` = a re-split after models were assigned. */
function splitModels(it: Item, b: Rec, at: string, by: string, again = false): void {
  const sp: Rec = { ...(b.split ?? { at, by: text(by, 120), how: '', lines: [] }) };
  const lines: string[] = (sp.lines ?? []).filter((ln: string) => !/^(?:step \d+ model: |re-split )/.test(ln));
  sp.models = runSteps(it).map((st) => { const m = stepModel(it, st); return { step: st.id, model: m.model, source: m.source, why: m.why }; });
  if (again) {
    sp.resplits = (Number(sp.resplits) || 0) + 1;
    sp.resplitAt = at; sp.resplitBy = text(by, 120);
    lines.push(text(`re-split ${sp.resplits} (${at}, ${by || 'console'}): models assigned by hand taken into account`, SPLIT_LINE_MAX));
  }
  sp.lines = [...lines, ...modelLines(it)];
  b.split = sp;
}

/** A model as a caller names it → "" (the splitter decides), fable or opus; anything else is refused. */
function modelWord(v: unknown): string {
  const m = String(v ?? '').trim().toLowerCase();
  if (MODEL_AUTO.includes(m)) return '';
  if (!MODELS.includes(m)) throw new Refused(`model is one of ${MODELS.map((x) => x || 'auto').join(', ')} (never Sonnet or Haiku)`, 'invalid');
  return m;
}

/**
 * Assign models by hand: `build` = the default for the whole build, `steps` = {step (id, number or words): model}; a
 * model is fable, opus or auto. A step that is running or has run keeps its model; nothing once landing or landed.
 * When the build was already split it is split again with the assignments. → {item, changed, resplit}
 */
export function assignModels(doc: Doc, ref: unknown, o: { build?: unknown; steps?: unknown; by?: string } = {}): { item: Item; changed: string[]; resplit: boolean } {
  const it = find(doc, ref);
  const by = o.by ?? '';
  if (MODEL_CLOSED.includes(it.status)) throw new Refused(`${q(it.title)} is ${STATUS[it.status]!.label.toLowerCase()}: nothing is left to run, so there is no model to assign`, 'conflict');
  if (o.steps !== undefined && o.steps !== null && !isObj(o.steps)) throw new Refused('steps is an object: {step id or number: fable | opus | auto}', 'invalid');
  const changed: string[] = [];
  const picks: Array<[number, Step, string]> = [];
  for (const [sref, word] of Object.entries((o.steps ?? {}) as Rec)) { // every pick is checked before anything changes
    const [i, st] = findStep(it, sref, modelSteps(it));
    const m = modelWord(word);
    if (m === (st.model || '')) continue;
    if (IN_PIPELINE.has(it.status) && MODEL_LOCKED.includes(st.status)) {
      throw new Refused(`step ${i + 1} of ${q(it.title)} ${st.status === 'running' ? 'is running' : 'has already run'} on ${modelLabel(stepModel(it, st).model)}: its model can't change now${st.status === 'running' ? ' (stop it first: its next run takes the new model)' : ''}`, 'conflict');
    }
    picks.push([i, st, m]);
  }
  const at = now();
  if (o.build !== undefined && o.build !== null) {
    const m = modelWord(o.build);
    if (m !== (it.model || '')) { it.model = m; changed.push(`the build → ${m ? modelLabel(m) : 'the splitter picks per step'}`); }
  }
  for (const [i, st, m] of picks) {
    st.model = m; st.updatedAt = at;
    changed.push(`step ${i + 1} → ${m ? modelLabel(m) : `no pick of its own (${modelLabel(stepModel(it, st).model)})`}`);
  }
  const resplit = changed.length > 0 && wasSplit(it);
  if (changed.length) {
    let say = `model assignment: ${changed.join('; ')}`;
    if (resplit) {
      const b: Rec = { ...(it.build ?? {}) };
      splitModels(it, b, at, by, true);
      b.resplit = { at, by: text(by, 120), n: b.split.resplits, why: text(say, 400) };
      it.build = b;
      say += `\nRe-split ${b.split.resplits} with the assigned models:\n${modelLines(it).join('\n')}`;
    }
    history(it, it.status, it.status, by, text(say, 6000));
    log(doc, it, 'models', text(say, 1000), by, { resplit });
    if (resplit) (doc._notify ??= []).push({ kind: 'resplit', id: it.id, title: it.title, by: text(by, 120) });
    touch(it);
  }
  return { item: it, changed, resplit };
}

/** What the model view shows for one plan or build: the build's line and every step's. */
export function modelsView(it: Item): Rec {
  const closed = MODEL_CLOSED.includes(it.status);
  return {
    id: it.id, title: it.title, status: it.status, closed, split: wasSplit(it), resplits: Number(it.build?.split?.resplits) || 0, build: buildModel(it),
    steps: modelSteps(it).map((st, i) => ({
      id: st.id, n: i + 1, title: st.title, status: st.status || 'todo', pick: st.model || '',
      locked: closed || (IN_PIPELINE.has(it.status) && MODEL_LOCKED.includes(st.status)), ...stepModel(it, st),
    })),
  };
}

/* ------------------------------------------------------------------ sub builds, and the pieces kept after a build is over
 *
 * A step that fails once moves to a sub build, with the steps that depend on it; the rest of the build goes on and
 * lands. The pipeline's host says so in its record of the build (`moved`); `takeMoved` takes each entry once. The sub
 * build is a build of its own (its own status, steps, PR and CI) and never holds its parent back. It waits for Brett's
 * word (`queueSubBuild`), and starts from main once the parent has landed. A sub build never makes a sub build.
 */

/** Whether an item is a sub build: it names the build it came from, and where it came from there. */
export const isSubBuild = (it: Rec | null | undefined): boolean => isObj(it) && typeof it.parentId === 'string' && !!it.parentId && isObj(it.origin);
/** The sub builds of a build, in the list's order: every item whose `parentId` is its id. */
export const subBuildsOf = (doc: Doc, id: string): Item[] => (id ? doc.items.filter((it: Item) => it.parentId === id) : []);
/** The build a sub build came from, or null (it is no sub build, or its parent is not in the live list). */
export const parentOf = (doc: Doc, it: Rec | null | undefined): Item | null => (isObj(it) && it.parentId ? doc.items.find((p: Item) => p.id === it.parentId) ?? null : null);
/** Whether a build is on main (or, a test-lane build that never lands, over and built): its sub builds may start. */
export const parentLanded = (it: Rec): boolean => it.status === 'landed' || (it.status !== 'failed' && endsOf(it).has(it.status));
/** A sub build that has not landed (what archiving its parent asks about). */
export const subBuildOpen = (it: Rec): boolean => it.status !== 'landed';

const MOVED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

/** One entry of the host's `moved` list, cleaned; refused when it names no sub build or no step. */
function movedEntry(parent: Item, e: unknown): MovedEntry {
  const no = (why: string, code = 'invalid') => new Refused(`the steps that moved out of ${q(parent.title)} were not taken: ${why}`, code);
  if (!isObj(e)) throw no('each entry of moved is an object: { subId, steps, failedStep, why, branch, texts, tries }');
  const subId = text(e.subId, 200).trim();
  if (!MOVED_ID_RE.test(subId)) throw no('an entry has no subId (letters, digits, dashes; 80 at most)');
  if (subId === parent.id) throw no('a sub build cannot have the id of the build it came from');
  const steps = uniq((Array.isArray(e.steps) ? e.steps : []).filter((x) => typeof x === 'string' && x.trim()).map((x: string) => x.slice(0, 80)));
  if (!steps.length) throw no(`the entry ${q(subId)} names no step`);
  const failedStep = text(e.failedStep, 80).trim() || steps[0]!;
  if (!steps.includes(failedStep)) throw no(`the failed step ${q(failedStep)} of ${q(subId)} is not among the steps that moved`);
  const texts: Record<string, string> = {};
  if (isObj(e.texts)) for (const id of steps) if (typeof e.texts[id] === 'string') texts[id] = text(e.texts[id]);
  return { subId, steps, failedStep, why: text(e.why, 2000).trim(), branch: text(e.branch, 200).trim(), texts, tries: triesOf(e.tries) };
}

/**
 * The list `moved` of the pipeline host's record of a build, taken in: each entry once. An entry whose sub build is
 * already there (live, or named on one of the build's steps: it may have been archived since) changes nothing, so the
 * same record read twice, or again after a restart, makes no second sub build. One thing it may still bring: steps
 * that joined the move later (the host ran the build's tests on what was left, and a finished step turned out to need
 * the failed one: the same entry, with more steps). While the sub build has not started they go to it, each once, and
 * are marked on the parent like the others; a sub build that has started, or is gone, takes none (refused: the host
 * tells it again, nothing is lost or half moved).
 *
 * For a new entry: the sub build is made right under its parent, planned, with `parentId`, the moved steps with their
 * full text (the host's `texts`, else the step's own), `origin` and `subWaiting: true`; the parent's steps are marked
 * `movedTo` and `movedWhy` and stay in its list. Nothing else of the parent changes: not its status, branch, PR or CI.
 * Brett is told once (`doc._notify`, kind `sub-build`). Refused, with nothing changed: an entry of a sub build (no sub
 * build of a sub build: its later tries are its own), a step the build does not have, a step that already moved, or
 * unfinished work kept on the parent's own branch (`parentBranch`: it would land with the parent).
 */
export function takeMoved(doc: Doc, parent: Item, moved: unknown, by = 'pipeline', parentBranch = ''): Item[] {
  const no = (why: string, code = 'conflict') => new Refused(`the steps that moved out of ${q(parent.title)} were not taken: ${why}`, code);
  if (!Array.isArray(moved)) throw no('moved is a list: [ { subId, steps, failedStep, why, branch, texts, tries } ]', 'invalid');
  const entries = moved.map((e) => movedEntry(parent, e));
  const all: Step[] = [...(designed(parent) ? (parent.buildSteps as Step[]) : []), ...((parent.steps ?? []) as Step[])];
  const known = new Set(all.map((st) => st.movedTo).filter(Boolean));
  const made: Item[] = [];
  const plans: Array<{ e: MovedEntry; src: Step[] }> = [];
  const joins: Array<{ e: MovedEntry; sub: Item; src: Step[] }> = [];
  const going = new Set<string>();
  const ownBranch = parentBranch || text(parent.build?.branch, 200);
  for (const e of entries) {
    const there = doc.items.find((x: Item) => x.id === e.subId);
    if (there && there.parentId !== parent.id) throw no(`${q(e.subId)} is already the id of ${q(there.title)}, which is not a sub build of it`);
    if (there || known.has(e.subId) || plans.some((p) => p.e.subId === e.subId)) { // taken before: nothing changes, but for steps that joined it later
      const late = e.steps.map((id) => all.find((x) => x.id === id)).filter((st): st is Step => !!st && !st.movedTo && !going.has(st.id));
      if (!late.length) continue;
      if (!there || !NOT_STARTED.has(there.status)) throw no(`step ${late.map((st) => q(st.title)).join(', ')} joined the sub build ${q(e.subId)} after it ${there ? 'started' : 'was put away'}: it can no longer take a step`);
      late.forEach((st) => going.add(st.id));
      joins.push({ e, sub: there, src: late });
      continue;
    }
    if (isSubBuild(parent)) throw no(`it is a sub build itself, and a sub build never makes a sub build (a step that fails there gets its later tries there)`);
    if (e.branch && ownBranch && e.branch === ownBranch) throw no(`the unfinished work of ${q(e.subId)} is on the build's own branch ${q(ownBranch)}: it is kept on a branch of its own, so it never lands with the build`);
    const src = e.steps.map((id) => {
      const st = all.find((x) => x.id === id);
      if (!st) throw no(`it has no step ${q(id)}`, 'invalid');
      if (st.movedTo || going.has(id)) throw no(`step ${q(st.title)} already moved to a sub build`);
      return st;
    });
    e.steps.forEach((id) => going.add(id));
    plans.push({ e, src });
  }
  const at = now();
  for (const { e, src } of plans) {
    const failed = src[e.steps.indexOf(e.failedStep)]!;
    const why = e.why || text(failed.result, 2000) || 'it failed';
    const sub = normItem({
      id: e.subId, title: text(`${parent.title}: ${failed.title}`, TITLE_MAX), status: 'planned', createdAt: at, updatedAt: at, statusAt: at, by: text(by, 120),
      notes: `Sub build of ${q(parent.title)}. Step ${q(failed.title)} failed there${src.length > 1 ? `, and ${src.length - 1} step${src.length === 2 ? '' : 's'} that need${src.length === 2 ? 's' : ''} it moved here with it` : ''}. Why: ${why}${e.branch ? `\nThe unfinished work is kept on the branch ${e.branch}.` : ''}`,
      type: parent.type, app: parent.app, priority: parent.priority, model: parent.model, tags: clone(parent.tags ?? []), scopes: clone(parent.scopes ?? []),
      parentId: parent.id, origin: { failedStep: e.failedStep, why, branch: e.branch, tries: e.tries }, subWaiting: true,
      steps: src.map((st) => ({
        id: st.id, title: st.title, text: e.texts[st.id] ?? text(st.text), files: clone(st.files ?? []), filesFrom: st.filesFrom, checks: clone(st.checks ?? []), model: st.model,
        after: (st.after ?? []).filter((a: string) => e.steps.includes(a)), status: 'todo', createdAt: at, updatedAt: at,
        // a step's own sub-steps go with it, unless the host's full text already holds them
        ...(!(st.id in e.texts) && subStepCount(st) ? { subSteps: clone(subStepsOf(st)) } : {}),
      })),
      history: [{ at, by: text(by, 120), from: '', to: 'planned', why: `sub build of ${parent.id}: step ${q(failed.title)} failed (${text(why, 300)}); it waits for Brett's word to be queued` }],
    });
    for (const st of src) {
      st.movedTo = e.subId;
      st.movedWhy = st.id === e.failedStep ? why : `it needs step ${q(failed.title)}, which failed: ${why}`;
      st.updatedAt = at;
    }
    doc.items.splice(indexOf(doc, parent.id) + 1 + made.length, 0, sub);
    made.push(sub);
    history(parent, parent.status, parent.status, by, `step ${q(failed.title)} failed (${text(why, 300)}): ${src.length === 1 ? 'it' : `it and ${src.length - 1} step${src.length === 2 ? '' : 's'} that need${src.length === 2 ? 's' : ''} it`} moved to the sub build ${q(sub.title)}; the rest goes on and lands`);
    (doc._notify ??= []).push({
      kind: 'sub-build', id: sub.id, title: sub.title, parent: parent.id, parentTitle: parent.title, failedStep: e.failedStep, why,
      moved: src.map((st) => st.title), goesOn: runSteps(parent).filter((st) => !st.movedTo).map((st) => st.title), waiting: true,
    });
  }
  for (const { e, sub, src } of joins) { // steps that joined a move later: into the sub build that waits, each once
    const failed = all.find((st) => st.id === e.failedStep);
    const why = text(sub.origin?.why, 2000) || e.why || 'it failed';
    sub.steps.push(...src.map((st) => normStep({
      id: st.id, title: st.title, text: e.texts[st.id] ?? text(st.text), files: clone(st.files ?? []), filesFrom: st.filesFrom, checks: clone(st.checks ?? []), model: st.model,
      after: (st.after ?? []).filter((x: string) => e.steps.includes(x)), status: 'todo', createdAt: at, updatedAt: at,
      ...(!(st.id in e.texts) && subStepCount(st) ? { subSteps: clone(subStepsOf(st)) } : {}),
    })));
    for (const st of src) {
      st.movedTo = e.subId;
      st.movedWhy = `it does not work without step ${q(failed?.title ?? e.failedStep)}, which failed: ${why}`;
      st.updatedAt = at;
    }
    const names = src.map((st) => q(st.title)).join(', ');
    history(sub, sub.status, sub.status, by, `${src.length === 1 ? 'step' : 'steps'} ${names} of ${q(parent.title)} moved here too: ${src.length === 1 ? 'it does' : 'they do'} not work without step ${q(failed?.title ?? e.failedStep)}`);
    history(parent, parent.status, parent.status, by, `${src.length === 1 ? 'step' : 'steps'} ${names} moved to the sub build ${q(sub.title)} too: ${src.length === 1 ? 'it does' : 'they do'} not work without step ${q(failed?.title ?? e.failedStep)}, which failed; the rest goes on and lands`);
    touch(sub);
  }
  if (made.length || joins.length) touch(parent);
  return made;
}

export interface QueueSub { by?: string; why?: string; emergency?: boolean; lane?: unknown; land?: boolean }

/**
 * Brett's word for a sub build: it stops waiting and is queued like any build (`parentId` and `origin` stay on it, so
 * the pipeline's host gets them and knows it is a sub build). It starts from main once the build it came from has
 * landed: given before that, his word is kept on it (`subQueue`) and it is queued at the landing. A sub build whose
 * parent is no longer in the live list (archived) is queued at once. Nothing else ever queues a sub build.
 * `lane` and `land` are the parent's when not said.
 */
export function queueSubBuild(doc: Doc, ref: unknown, o: QueueSub = {}): Item {
  const it = find(doc, ref);
  if (!isSubBuild(it)) throw new Refused(`${q(it.title)} is not a sub build: send it to the queue like any plan`, 'conflict');
  if (!NOT_STARTED.has(it.status)) throw new Refused(`${q(it.title)} is ${STATUS[it.status]!.label.toLowerCase()}: ${it.status === 'failed' ? 're-plan it (recall), then queue it' : 'it is past the queue'}`, 'conflict');
  if (it.status === 'queued') throw new Refused(`${q(it.title)} is already queued`, 'conflict');
  if (!it.steps.length) throw new Refused(`${q(it.title)} has no steps: add at least one before queueing it`, 'invalid');
  const parent = parentOf(doc, it);
  const lane = laneName(o.lane ?? (parent ? laneOf(parent) : 'live'));
  const land = o.land ?? (lane === 'test' && !!parent?.testLand);
  const by = text(o.by, 120);
  if (parent && !parentLanded(parent)) {
    if (it.subQueue) throw new Refused(`${q(it.title)} is already set to be queued once ${q(parent.title)} has landed`, 'conflict');
    delete it.subWaiting;
    it.subQueue = { by, at: now(), why: text(o.why, 400), emergency: !!o.emergency, lane, land: !!land };
    history(it, it.status, it.status, by, `Brett's word to queue it: it is queued once ${q(parent.title)} has landed (it starts from main)`);
    touch(it);
    return it;
  }
  delete it.subWaiting;
  delete it.subQueue;
  return send(doc, it.id, 'queued', { by, why: o.why || `sub build of ${it.parentId}, queued on Brett's word`, emergency: !!o.emergency, lane, land: !!land, sub: true });
}

/** A build has landed: its sub builds Brett already gave his word for are queued now. One that cannot be (a full queue) keeps his word and says why. */
function queueAtLanding(doc: Doc, parent: Item): void {
  for (const sub of subBuildsOf(doc, parent.id)) {
    if (!isObj(sub.subQueue) || !NOT_STARTED.has(sub.status) || sub.status === 'queued') continue;
    const w: Rec = sub.subQueue;
    try {
      delete sub.subQueue;
      send(doc, sub.id, 'queued', { by: text(w.by, 120), why: w.why || `${q(parent.title)} has landed: queued on Brett's word, given before`, emergency: !!w.emergency, lane: w.lane, land: !!w.land, sub: true });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      sub.subQueue = w;
      history(sub, sub.status, sub.status, 'pipeline', `${q(parent.title)} has landed, but it was not queued: ${e.message}`);
    }
  }
}

/**
 * Queue again the sub builds whose parent has landed and that still hold Brett's word (a landing that found the queue
 * full). Returns the ones queued.
 */
export function queueLandedSubs(doc: Doc): Item[] {
  const was = new Set(doc.items.filter((it: Item) => it.status === 'queued').map((it: Item) => it.id));
  for (const p of doc.items.filter((it: Item) => parentLanded(it))) queueAtLanding(doc, p);
  return doc.items.filter((it: Item) => it.status === 'queued' && !was.has(it.id) && isSubBuild(it));
}

/** How a piece ended, in a word or two. */
function endedWord(st: Step): string {
  if (st.movedTo) return 'moved to a sub build';
  const status: string = st.status || 'todo';
  return status === 'done' ? 'done' : status === 'failed' ? 'failed' : status === 'skipped' ? 'skipped' : status === 'running' ? 'stopped while it ran' : 'not started';
}

/**
 * Keep a copy of the splitter's pieces on the build (`keptPieces`): the build steps as they are now. `over` = the
 * build was stopped, or has landed or failed: each piece then says how it ended (`ended`), and the copy is what stays
 * when the build steps themselves are dropped. A build with no pieces keeps what it had. Only ever written here.
 */
export function keepPieces(it: Item, over = false): void {
  if (!designed(it)) return;
  it.keptPieces = (clone(it.buildSteps) as Step[]).map((st) => {
    const { ended: _e, ...rest } = st;
    return over ? { ...rest, ended: endedWord(st) } : rest;
  });
}

/** The pieces kept on a build, to read: [] when it has none. Never the sub-steps Brett writes himself (`subStepsOf`). */
export const keptPiecesOf = (it: Rec | null | undefined): KeptPiece[] => (isObj(it) && Array.isArray(it.keptPieces) ? it.keptPieces : []);

/**
 * Archive a build together with its sub builds: the rows to write and the ids that leave the live list. `subBuilds`
 * is the answer to what to do with a sub build that has not landed: "archive" (it goes with its parent) or "keep" (it
 * stays a build of its own, still naming its parent). With such a sub build and no answer it is refused, so the screen
 * asks. A sub build that has landed always stays. A sub build the pipeline has cannot be archived: recall it, or keep it.
 */
export function archiveWithSubs(doc: Doc, ref: unknown, o: { subBuilds?: unknown; by?: string; reason?: string; at?: string } = {}): { rows: Rec[]; item: Item; archivedSubs: Item[]; keptSubs: Item[] } {
  const it = find(doc, ref);
  if (!EDITABLE.has(it.status) && it.status !== 'landed') throw new Refused(`${q(it.title)} is ${STATUS[it.status]!.label.toLowerCase()}: the pipeline has it, so it can't be archived now (recall it first)`, 'conflict');
  const open = subBuildsOf(doc, it.id).filter(subBuildOpen);
  const answer = o.subBuilds === 'archive' || o.subBuilds === 'keep' ? o.subBuilds : '';
  if (open.length && !answer) {
    throw new Refused(`${q(it.title)} has ${open.length === 1 ? 'a sub build that has' : `${open.length} sub builds that have`} not landed (${open.slice(0, 3).map((s) => q(s.title)).join(', ')}): say whether to archive ${open.length === 1 ? 'it' : 'them'} with it or keep ${open.length === 1 ? 'it' : 'them'}`, 'conflict');
  }
  const going = answer === 'archive' ? open : [];
  const busy = going.find((s) => !EDITABLE.has(s.status));
  if (busy) throw new Refused(`the sub build ${q(busy.title)} is ${STATUS[busy.status]!.label.toLowerCase()}: the pipeline has it, so it can't be archived now (recall it first, or keep it)`, 'conflict');
  const at = o.at || now(); // the caller's clock when it has one (the store's), so archives in one millisecond still keep their order
  const rows = [
    archiveRow(clone(it), { kind: 'plan', by: o.by, reason: o.reason, at }),
    ...going.map((s) => archiveRow(clone(s), { kind: 'plan', by: o.by, reason: text(o.reason, 1500) || `archived with ${q(it.title)}, the build it came from`, plan: it, at })),
  ];
  const gone = new Set([it.id, ...going.map((s) => s.id)]);
  doc.items = doc.items.filter((x: Item) => !gone.has(x.id));
  return { rows, item: it, archivedSubs: going, keptSubs: answer === 'keep' ? open : [] };
}

/* ------------------------------------------------------------------ the archive row */

/** A row id the tables take (letters, digits, dashes and underscores; 64 at most). */
export function archiveId(...parts: string[]): string {
  const raw = parts.filter(Boolean).join('-');
  let s = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  if (s !== raw || s.length > 60) { // anything changed or cut: a hash of the original keeps two ids apart
    let h = 5381;
    for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
    s = `${s.slice(0, 48).replace(/[-_]+$/, '')}-${h.toString(16).padStart(8, '0')}`;
  }
  return s || newId('a');
}

export function archiveRow(item: Rec, o: { kind: string; sourceSet?: string; by?: string; reason?: string; rowId?: string; plan?: Rec | null; at?: string }): Rec {
  return {
    $axf: ARCHIVE_SCHEMA, id: o.rowId || archiveId('bs', item.id || newId('x')), kind: o.kind, title: text(item.title, TITLE_MAX) || '(untitled)',
    status: text(item.status, 40), sourceSet: o.sourceSet || 'build-studio', sourceId: text(item.id, 200),
    archivedAt: o.at || now(), archivedBy: text(o.by, 120) || 'console', reason: text(o.reason, 2000),
    ...(o.plan ? { plan: { id: o.plan.id, title: o.plan.title } } : {}), item,
  };
}

/** An archive row back as a live plan (always planned): a plan as it was, a step as its own plan. */
export function fromArchive(row: Rec, by = ''): Item {
  const at = now();
  const src: Rec = isObj(row.item) ? row.item : {};
  const it: Rec = row.kind === 'step'
    ? { title: src.title || row.title, notes: row.plan ? `From the plan ${q(row.plan.title ?? '')}.` : '', steps: [src] }
    : clone(src);
  it.title ??= row.title;
  Object.assign(it, { status: 'planned', emergency: false, queueRank: 0, statusAt: at, updatedAt: at, sentAt: '', startedAt: '', finishedAt: '', build: {}, by: it.by || by, lane: '' });
  it.createdAt ??= at;
  it.id = it.id || newId('p');
  it.history = [...(it.history ?? []), { at, by, from: 'archived', to: 'planned', why: `unarchived from ${row.sourceSet}` }];
  return normItem(it);
}
