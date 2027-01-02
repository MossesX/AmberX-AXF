/**
 * What each build step really used, kept in Postgres on axHub, and nowhere else (runpod-usage@1).
 *
 * The Power tab and the pipeline's slot limit work from what steps used before: CPU, memory and time, measured for
 * each step as it ends. This file is the only one that reads or writes those measurements. It writes no file, keeps
 * nothing in a browser and holds no credential. It is handed the plugin's own tables by the shell (`ctx.table`).
 *
 *   table `power-usage`   one row per measured run of a step (`m-<build>-<step>-<attempt>`): where it ran, the cores
 *                         it used on average and at its most, the most memory it held, how long it took, when it ended,
 *                         the step's model, the size of the machine it ran on and how the run ended. A run whose CPU
 *                         and memory could not be measured is kept too, marked `timeOnly`: its time is real, and it
 *                         is never counted into what a step is expected to use
 *   table `power-state`   `schema`  the version the rows are in (the migration's own row)
 *                         `summary` every kept measurement, oldest first, so the history is one read
 *
 * The plugin's `plugin.json` names both tables (`USAGE_TABLES`); the shell refuses any other.
 *
 * The migration (`migrate`) runs before the first read or write, once per version, in order, and doing it twice
 * changes nothing. Version 1 takes whatever the measurement table holds, removes rows that are not measurements, and
 * makes the summary.
 *
 * One write, whole or not at all: a measurement is written as its row first, then the summary. The summary is made
 * again from the rows whenever it does not count what the table holds, so a write cut off half way loses nothing.
 * Measuring the same run of a step twice writes the same row. Only the newest `USAGE_KEEP` measurements are kept.
 *
 * Until `ENOUGH_MEASUREMENTS` steps have been measured the history says it is a guess (`guess: true`).
 */
import type { PluginContext, PluginTable } from '../../../../../framework/core/amberx-plugin-contract';

export const USAGE_SCHEMA = 'runpod-usage@1';
export const USAGE_VERSION = 1;

export const T_USAGE = 'power-usage';
export const T_POWER_STATE = 'power-state';
export const ROW_SCHEMA = 'schema';
export const ROW_SUMMARY = 'summary';

/** What the plugin's `plugin.json` names for the store. */
export const USAGE_TABLES = Object.freeze([
  Object.freeze({ id: T_USAGE, label: 'What each build step used (CPU, memory, time)' }),
  Object.freeze({ id: T_POWER_STATE, label: 'Power: the measurements\' summary and version' }),
]);

/** How many measured steps are enough for the expected use to be more than a guess. */
export const ENOUGH_MEASUREMENTS = 20;
/** How many measurements are kept; older ones are removed as new ones are written. */
export const USAGE_KEEP = 400;

export type UsagePlace = 'vps' | 'pod';

/** One measured run of one build step. */
export interface Measurement {
  /** its row */
  id: string;
  build: string;
  step: string;
  /** which try of the step this was, from 1 */
  attempt: number;
  where: UsagePlace;
  /** the pod it ran on, when it ran on one */
  pod?: string;
  /** the cores it used on average while it ran */
  cpuCores: number;
  /** the most cores it used at once */
  cpuPeak: number;
  /** the most memory it held at once, in GB */
  memGb: number;
  /** how long it ran */
  seconds: number;
  /** it used a graphics card */
  gpu: boolean;
  /** when it ended */
  at: string;
  /** the step's model, when it was told */
  model?: string;
  /** the size of the machine it ran on, when it was told */
  machine?: UsageMachine;
  /** only the time was measured: `cpuCores`, `cpuPeak` and `memGb` are 0 and are never counted */
  timeOnly?: boolean;
  /** how the run ended: done, failed, stopped or timeout */
  ended?: string;
}

/** The size of the machine a step ran on. */
export interface UsageMachine { cores: number; memGb: number; gpu?: boolean }

/** What is handed in to write one measurement. */
export interface MeasurementInput {
  build: string;
  step: string;
  attempt?: number;
  where?: UsagePlace;
  pod?: string;
  cpuCores: number;
  cpuPeak?: number;
  memGb: number;
  seconds: number;
  gpu?: boolean;
  at?: string;
  model?: string;
  machine?: { cores?: number; memGb?: number; gpu?: boolean } | null;
  /** true = only the time was measured; the cores and the memory may then be 0 */
  timeOnly?: boolean;
  ended?: string;
}

/** The history the power model reads. */
export interface UsageHistory {
  /** the runs whose CPU and memory were measured, oldest first: what a step's expected use is worked out from */
  measurements: Measurement[];
  /** the runs of which only the time was measured, oldest first (kept, never counted into the expected use) */
  timeOnly?: Measurement[];
  /** how many measured ones there are */
  count: number;
  /** how many are enough (`ENOUGH_MEASUREMENTS`) */
  enough: number;
  /** true until there are enough: what is worked out from it is a guess */
  guess: boolean;
}

export interface HistoryQuery { where?: UsagePlace; limit?: number }

export interface UsageStore {
  /** bring the rows up to this version; done before every first read or write anyway */
  migrate(): Promise<{ from: number; to: number }>;
  /** write one measurement; the same run of a step measured twice is one row */
  record(input: MeasurementInput): Promise<Measurement>;
  /** the measurements kept, oldest first, and whether they are enough */
  history(query?: HistoryQuery): Promise<UsageHistory>;
}

export class UsageError extends Error {
  code: 'invalid' | 'failed';
  constructor(code: UsageError['code'], message: string) { super(message); this.name = 'UsageError'; this.code = code; }
}

export type UsageContext = Pick<PluginContext, 'table'>;
export interface UsageOptions { now?: () => string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, cap: number): string => String(v ?? '').trim().slice(0, cap);
const amount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : null);

/** A short mark of a text, the same every time. */
function mark(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** The row of one run of one step: letters, digits and dashes; two different runs never share one. */
export function measurementId(build: string, step: string, attempt = 1): string {
  const raw = `m-${build}-${step}-${attempt}`;
  if (/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/.test(raw)) return raw;
  const clean = raw.replace(/[^A-Za-z0-9-]+/g, '-').slice(0, 60).replace(/-+$/, '');
  return `${clean}-${mark(raw)}`;
}

/** A measurement as it is kept, or null when what was handed in is not one. Pure. */
export function measurementOf(input: unknown, now = ''): Measurement | null {
  if (!isObj(input)) return null;
  const build = text(input.build, 120);
  const step = text(input.step, 120);
  const seconds = amount(input.seconds);
  // a run of which only the time was measured has no cores and no memory to keep: they are 0, and it says so
  const timeOnly = input.timeOnly === true;
  const cpuCores = timeOnly ? 0 : amount(input.cpuCores);
  const memGb = timeOnly ? 0 : amount(input.memGb);
  if (!build || !step || cpuCores === null || memGb === null || seconds === null) return null;
  const attempt = Number.isInteger(input.attempt) && (input.attempt as number) > 0 ? (input.attempt as number) : 1;
  const pod = text(input.pod, 120);
  const where: UsagePlace = input.where === 'pod' || (input.where !== 'vps' && pod) ? 'pod' : 'vps';
  const at = text(input.at, 40) || now;
  return {
    id: measurementId(build, step, attempt), build, step, attempt, where, ...(where === 'pod' && pod ? { pod } : {}),
    cpuCores, cpuPeak: timeOnly ? 0 : Math.max(cpuCores, amount(input.cpuPeak) ?? cpuCores), memGb, seconds, gpu: input.gpu === true, at,
    ...(text(input.model, 80) ? { model: text(input.model, 80) } : {}),
    ...(machineOf(input.machine) ? { machine: machineOf(input.machine)! } : {}),
    ...(timeOnly ? { timeOnly: true } : {}),
    ...(ENDS.includes(text(input.ended, 20)) ? { ended: text(input.ended, 20) } : {}),
  };
}

/** How a measured run can have ended. */
const ENDS: readonly string[] = ['done', 'failed', 'stopped', 'timeout'];

/** A machine's size as it is kept, or null when it names no cores or no memory. Pure. */
function machineOf(v: unknown): UsageMachine | null {
  if (!isObj(v)) return null;
  const cores = amount(v.cores);
  const memGb = amount(v.memGb);
  return cores === null || memGb === null ? null : { cores, memGb, ...(v.gpu === true ? { gpu: true } : {}) };
}

/** Every kept run, oldest first. Pure. */
const inOrder = (list: readonly Measurement[]): Measurement[] => [...list].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

/** A history from a plain list of measurements: counted, oldest first, a guess until there are enough. Pure. */
export function historyOf(list: readonly Measurement[] = []): UsageHistory {
  const all = inOrder(list);
  // a run of which only the time is known says nothing of the cores and memory a step uses: it is kept beside them
  const measurements = all.filter((m) => !m.timeOnly);
  const timeOnly = all.filter((m) => m.timeOnly);
  return { measurements, ...(timeOnly.length ? { timeOnly } : {}), count: measurements.length, enough: ENOUGH_MEASUREMENTS, guess: measurements.length < ENOUGH_MEASUREMENTS };
}

const GETS_AT_ONCE = 16;
async function each<A, B>(list: readonly A[], fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(list.length);
  let next = 0;
  const run = async () => { for (let i = next++; i < list.length; i = next++) out[i] = await fn(list[i]!); };
  await Promise.all(Array.from({ length: Math.min(GETS_AT_ONCE, list.length) }, run));
  return out;
}

export function createUsageStore(ctx: UsageContext, o: UsageOptions = {}): UsageStore {
  const now = o.now ?? (() => new Date().toISOString());
  let usage: PluginTable | null = null;
  let state: PluginTable | null = null;
  const rowsT = () => (usage ??= ctx.table(T_USAGE));
  const stateT = () => (state ??= ctx.table(T_POWER_STATE));
  let migrated = false;
  let turn: Promise<unknown> = Promise.resolve();

  /** One after the other: every read and write waits for the one before it. */
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const mine = turn.then(fn, fn);
    turn = mine.catch(() => undefined);
    return mine;
  };

  /** The summary made from the rows themselves; rows that are not measurements are removed. */
  const rebuild = async (names: readonly string[]): Promise<Measurement[]> => {
    const got = await each(names, (r) => rowsT().get(r));
    const kept: Measurement[] = [];
    for (let i = 0; i < names.length; i++) {
      const m = measurementOf(got[i]);
      if (m && m.at && m.id === names[i]) kept.push(m);
      else await rowsT().delete(names[i]!);
    }
    const list = inOrder(kept);
    await stateT().put(ROW_SUMMARY, { rows: list });
    return list;
  };

  /** Each version's change, in order. A new shape of the rows is a new entry here, never an edit of an old one. */
  const MIGRATIONS: ReadonlyArray<{ to: number; run: () => Promise<void> }> = [
    { to: 1, run: async () => { await rebuild(await rowsT().rows()); } },
  ];

  const migrateNow = async (): Promise<{ from: number; to: number }> => {
    const s = await stateT().get(ROW_SCHEMA);
    const from = isObj(s) && Number.isInteger(s.version) ? (s.version as number) : 0;
    if (from > USAGE_VERSION) throw new UsageError('failed', `the measurements are in version ${from}, newer than this code reads (${USAGE_VERSION})`);
    for (const m of MIGRATIONS) {
      if (m.to <= from) continue;
      await m.run();
      await stateT().put(ROW_SCHEMA, { $axf: USAGE_SCHEMA, version: m.to, at: now() });
    }
    migrated = true;
    return { from, to: USAGE_VERSION };
  };
  const ready = async () => { if (!migrated) await migrateNow(); };

  /** Every kept measurement, oldest first: the summary, made again when it does not count what the table holds. */
  const all = async (): Promise<Measurement[]> => {
    await ready();
    const names = await rowsT().rows();
    const s = await stateT().get(ROW_SUMMARY);
    const rows = isObj(s) && Array.isArray(s.rows) ? s.rows.map((r) => measurementOf(r)).filter((m): m is Measurement => !!m) : null;
    const held = new Set(names);
    if (rows && rows.length === names.length && rows.every((m) => held.has(m.id))) return rows;
    return rebuild(names);
  };

  const record = async (input: MeasurementInput): Promise<Measurement> => {
    const m = measurementOf(input, now());
    if (!m) throw new UsageError('invalid', 'a measurement names its build and step, and its cores, memory (GB) and seconds are numbers above zero (a time-only one: its seconds)');
    const before = (await all()).filter((x) => x.id !== m.id);
    await rowsT().put(m.id, m);
    const list = inOrder([...before, m]);
    const old = list.splice(0, Math.max(0, list.length - USAGE_KEEP));
    for (const x of old) await rowsT().delete(x.id);
    await stateT().put(ROW_SUMMARY, { rows: list });
    return m;
  };

  const history = async (q: HistoryQuery = {}): Promise<UsageHistory> => {
    let list = await all();
    if (q.where) list = list.filter((m) => m.where === q.where);
    const limit = Number.isInteger(q.limit) && (q.limit as number) > 0 ? (q.limit as number) : USAGE_KEEP;
    return historyOf(list.slice(-limit));
  };

  return Object.freeze({
    migrate: () => inTurn(migrateNow),
    record: (input: MeasurementInput) => inTurn(() => record(input)),
    history: (q?: HistoryQuery) => inTurn(() => history(q)),
  });
}
