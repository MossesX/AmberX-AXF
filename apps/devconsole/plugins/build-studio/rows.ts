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
 */
import { CONTRACT } from './contract';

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
function mark(s: string): string {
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

/** A row with only the fields a list shows. Pure. */
export function light(row: Row, fields: readonly string[]): Row {
  const out: Row = {};
  for (const f of fields) if (f in row) out[f] = row[f];
  return out;
}
