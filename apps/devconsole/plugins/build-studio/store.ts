/**
 * Where Build Studio keeps things: rows in Postgres on axHub, and nowhere else (build-studio-store@1).
 *
 * The plugin is handed its own tables and settings by the shell (`ctx.table`, `ctx.settings`: the plugin's own part
 * of the store, `plugins/build-studio`). This file is the only one of the plugin that reads or writes them. It writes
 * no file, keeps nothing in a browser and holds no credential; what it remembers between two reads (the last document,
 * the two indexes) is a copy of rows, thrown away whenever a write fails.
 *
 *   live       table `items`     one row per plan or build (its steps inside it, and each step's sub-steps inside
 *                                the step: no row, table or revision of their own, so a plan saved before there were
 *                                sub-steps is read and written back as it was)
 *              table `state`     `head` (the revision and the order of the items) and one row per other part of the
 *                                document (`k-control`, `k-undo`, …)
 *   archive    table `archive`   one row per archived plan, step or old build record. Reading the live data never
 *                                reads it. Its list is the state row `archive-index` (each row without its item)
 *   test log   table `test-log`  one row per run of a test-lane build; its list is the state row `test-log-index`
 *   settings   the numbers Brett sets are settings of the plugin (`rows.ts` → KNOBS): the shell stores them; who
 *              changed one, when, from what to what is the state row `knob-log`
 *   the switch RunPod slots or VPS slots, with "use the VPS when RunPod is down" and the most per day: the state row
 *              `slots-switch` (one row, read by the screens, voice and the pipeline alike; its last changes with it).
 *              No row = how it starts out: VPS, the fallback off, no limit. The day's spending on build pods and
 *              whether the phone was told the limit is reached is the state row `slots-day`
 *
 * One write, whole or not at all. A plugin's table takes one row at a time, so a write of more than one row is first
 * written down as one row (the state row `journal`: every row it will put and remove), then done, then the journal
 * row is removed. A write cut off half way (a crash, a lost connection) is finished from its journal before the next
 * read, so a plan is never in the live list and the archive at once, a test-log event is never missing from a move it
 * belongs to, and nothing is lost. Writes are idempotent: doing a journal twice gives the same rows.
 *
 * One writer at a time: every read-change-write of this plugin goes through `change` or `move`, one after the other.
 * A document saved from an older revision than the one stored is refused (`conflict`), never written over.
 *
 * Whose row it is: every row of every table is an object with the field `owner` kept free at its top (`rows.ts` →
 * OWNER_FIELD). A store made for an owner (`StoreOptions.owner`: a user id) writes that id on every row it puts, in
 * every table, and takes it off as it reads, so what is read is what was saved. No owner given (today): no field.
 *
 * The lists carry each row's mark (`sum`: everything the whole row holds), so a copy can be checked against what it
 * was copied from without reading every row again.
 */
import type { PluginContext, PluginTable } from '../../../../framework/core/amberx-plugin-contract';
import {
  changeSlotsSwitch, fold, normSlotsSwitch, normalize, slotsDay as dayOfRow, slotsSwitchLog as logOf, testLogRow,
  type Doc, type Item, type SlotsDay, type SlotsSwitch, type SlotsSwitchChange,
} from './model';
import {
  ARCHIVE_LIGHT, KNOBS, KNOB_LOG_MAX, ROW_ARCHIVE_INDEX, ROW_HEAD, ROW_JOURNAL, ROW_KNOB_LOG, ROW_TEST_LOG_INDEX, SCHEMA, SUM_FIELD, TEST_LOG_LIGHT,
  T_ARCHIVE, T_BUILD_PODS, T_ITEMS, T_RUNPOD_CHECK, T_STATE, T_STEP_RUNS, T_TEST_LOG, isObj, knobOf, knobRead, knobValue, listed, partRow, partsOf, rowKey, withOwner, withoutOwner, type Row,
} from './rows';

/** What the store needs of the plugin's context: its tables and its settings. */
export type StoreContext = Pick<PluginContext, 'table' | 'settings'>;

export interface StoreOptions {
  /** fill in a document as it is read; none = the model's own (`model.ts` → normalize) */
  normalize?: (doc: Doc) => Doc;
  /** the time now (tests) */
  now?: () => string;
  /** the user id of the rows' owner: written on every row, taken off as it is read; none = rows carry no owner */
  owner?: string;
}

interface Op { t: string; op: 'put' | 'delete'; row: string; data?: unknown }
interface Head { $axf: string; rev: number; order: string[]; parts: string[]; updatedAt: string }
interface Journal { ops: Op[]; at: string }

export interface ArchiveQuery { q?: string; source?: string; kind?: string; limit?: number; offset?: number; order?: string }
export interface ArchiveList { rows: Row[]; total: number; offset: number; limit: number; counts: Record<'sourceSet' | 'kind', Record<string, number>> }
export interface TestLogQuery { build?: string; state?: string; limit?: number }
export interface KnobChange { key: string; from: number; to: number; by: string; at: string; why: string }

/** The state row of the switch, and the one of the day's spending on build pods. */
export const ROW_SLOTS_SWITCH = 'slots-switch';
export const ROW_SLOTS_DAY = 'slots-day';
/** The state row of the slot limit's setting: automatic, or his own number (`slotlimit.ts`). No row = automatic. */
export const ROW_SLOT_SETTING = 'slot-setting';

export interface BuildStudioStore {
  /** the live document: every plan and build in order, and its other parts */
  load(): Promise<Doc>;
  /** write a document read at the stored revision; its revision goes up by one */
  save(doc: Doc): Promise<Doc>;
  /** read, change, write, as one turn; nothing is written when `fn` throws */
  change<T>(fn: (doc: Doc) => T | Promise<T>): Promise<T>;
  /**
   * one write: the document (when given), archive rows written and archive rows removed, together or not at all.
   * `runs` are test-lane runs written whole, as they are (a reading of the old Build Studio: `importer.ts`)
   */
  move(doc: Doc | null, put?: readonly Row[], remove?: readonly string[], runs?: readonly Row[]): Promise<Doc | null>;
  archiveGet(id: string): Promise<Row | null>;
  archiveList(query?: ArchiveQuery): Promise<ArchiveList>;
  testLogGet(run: string): Promise<Row | null>;
  testLogList(query?: TestLogQuery): Promise<{ rows: Row[]; total: number }>;
  /** every number Brett sets, as it is now */
  knobs(): Promise<Record<string, number>>;
  /** change one of them; refused when it is not a whole number in its range */
  setKnob(key: string, value: unknown, by?: string, why?: string): Promise<KnobChange>;
  knobLog(): Promise<KnobChange[]>;
  /** the switch: RunPod slots or VPS slots, the fallback and the most per day (how it starts out when nothing is kept) */
  slotsSwitch(): Promise<SlotsSwitch>;
  /** change it (`{ where?, fallbackToVps?, mostPerDay? }`); refused when a value is not one of its kind, and nothing is written then */
  setSlotsSwitch(patch: Record<string, unknown>, by?: string, why?: string): Promise<{ switch: SlotsSwitch; changes: SlotsSwitchChange[] }>;
  slotsSwitchLog(): Promise<SlotsSwitchChange[]>;
  /** the spending on build pods of `day` (YYYY-MM-DD); another day kept, or none, reads as a day with nothing spent */
  slotsDay(day: string): Promise<SlotsDay>;
  /**
   * bring the day up to the pool's total spent so far, as one turn; `noticed: true` marks that the phone was told.
   * Answers the day after it and `first` = this call is the one that marked it (so one caller tells, never two)
   */
  slotsDayUpdate(day: string, total: number | null, o?: { noticed?: boolean }): Promise<{ day: SlotsDay; first: boolean }>;
  /** the slot limit's setting as it is kept (automatic, or his own number); nothing kept = null (automatic) */
  slotSetting(): Promise<unknown>;
  /** keep it; automatic is how it starts out, so it leaves no row */
  setSlotSetting(setting: { mode: string; slots: number | null; by?: string; at?: string }): Promise<void>;
  /** the table of the pipeline's build pods (`build-pods.ts`): the pool reads and writes its rows through this */
  podsTable(): PluginTable;
  /** the table of the steps sent to run (`runs.ts`) */
  runsTable(): PluginTable;
  /** the table of the RunPod check (`switch.ts`), one row */
  checkTable(): PluginTable;
  /** forget what is remembered of the rows, so the next read is of the rows themselves */
  forget(): void;
}

export class StoreError extends Error {
  code: 'invalid' | 'conflict' | 'failed';
  constructor(code: StoreError['code'], message: string) { super(message); this.name = 'StoreError'; this.code = code; }
}

const GETS_AT_ONCE = 16;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const text = (v: unknown, cap: number): string => String(v ?? '').slice(0, cap);

/** Run `fn` over every value, a few at a time, results in order. */
async function each<A, B>(list: readonly A[], fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(list.length);
  let next = 0;
  const run = async () => { for (let i = next++; i < list.length; i = next++) out[i] = await fn(list[i]!); };
  await Promise.all(Array.from({ length: Math.min(GETS_AT_ONCE, list.length) }, run));
  return out;
}

export function createStore(ctx: StoreContext, o: StoreOptions = {}): BuildStudioStore {
  const now = o.now ?? (() => new Date().toISOString());
  const owner = text(o.owner, 120).trim();
  const tables = new Map<string, PluginTable>();
  /** A table of the plugin. Every row put is an object; with an owner, the owner's id goes on as it is put and comes off as it is read. */
  const opened = (id: string): PluginTable => {
    const t = ctx.table(id);
    return {
      rows: () => t.rows(),
      delete: (row) => t.delete(row),
      get: async (row) => { const d = await t.get(row); return owner && isObj(d) ? withoutOwner(d) : d; },
      put: async (row, data) => {
        if (!isObj(data)) throw new StoreError('invalid', `the row ${id}/${row} is not an object: every row is one, so its owner can be written on it`);
        await t.put(row, withOwner(data, owner));
      },
    };
  };
  const table = (id: string): PluginTable => {
    let t = tables.get(id);
    if (!t) tables.set(id, (t = opened(id)));
    return t;
  };
  const state = () => table(T_STATE);

  /** the last document read or written, as text, with what each row held (to write only what changed) */
  let last: { rev: number; doc: string; items: Map<string, string>; parts: Map<string, string> } | null = null;
  let indexes = new Map<string, Row[]>();
  /** a write may have been cut off: look for its journal before the next read */
  let unsure = true;
  let turn: Promise<unknown> = Promise.resolve();

  const forget = () => { last = null; indexes = new Map(); unsure = true; };

  /** One after the other: every read-change-write waits for the one before it. */
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const mine = turn.then(fn, fn);
    turn = mine.catch(() => undefined);
    return mine;
  };

  const apply = async (ops: readonly Op[]) => {
    for (const op of ops) {
      if (op.op === 'put') await table(op.t).put(op.row, op.data);
      else await table(op.t).delete(op.row);
    }
  };

  /** Finish a write that was cut off, from its journal. */
  const recover = async () => {
    if (!unsure) return;
    const j = (await state().get(ROW_JOURNAL)) as Journal | null;
    if (isObj(j) && Array.isArray(j.ops)) {
      await apply(j.ops);
      await state().delete(ROW_JOURNAL);
      last = null;
      indexes = new Map();
    }
    unsure = false;
  };

  /** One write of several rows: written down first, then done. Anything remembered is dropped if it fails. */
  const write = async (ops: Op[]) => {
    if (!ops.length) return;
    try {
      if (ops.length > 1) await state().put(ROW_JOURNAL, { ops, at: now() } satisfies Journal);
      await apply(ops);
      if (ops.length > 1) await state().delete(ROW_JOURNAL);
    } catch (e) {
      forget();
      throw e;
    }
  };

  const headOf = async (): Promise<Head> => {
    const h = (await state().get(ROW_HEAD)) as Partial<Head> | null;
    return {
      $axf: SCHEMA, rev: isObj(h) && Number.isInteger(h.rev) ? (h.rev as number) : 0,
      order: isObj(h) && Array.isArray(h.order) ? h.order.filter((x): x is string => typeof x === 'string') : [],
      parts: isObj(h) && Array.isArray(h.parts) ? h.parts.filter((x): x is string => typeof x === 'string') : [],
      updatedAt: isObj(h) && typeof h.updatedAt === 'string' ? h.updatedAt : '',
    };
  };

  const remember = (doc: Doc) => {
    last = {
      rev: doc.rev, doc: JSON.stringify(doc),
      items: new Map(doc.items.map((it) => [it.id, JSON.stringify(it)])),
      parts: new Map(partsOf(doc).map((k) => [k, JSON.stringify(doc[k])])),
    };
  };

  const read = async (): Promise<Doc> => {
    await recover();
    const head = await headOf();
    if (last && last.rev === head.rev) return JSON.parse(last.doc) as Doc;
    const rows = await table(T_ITEMS).rows();
    const got = await each(rows, (r) => table(T_ITEMS).get(r));
    const byId = new Map<string, Item>();
    for (const it of got) if (isObj(it) && typeof it.id === 'string' && it.id && !byId.has(it.id)) byId.set(it.id, it as Item);
    const items: Item[] = [];
    for (const id of head.order) { const it = byId.get(id); if (it) { items.push(it); byId.delete(id); } }
    // a row the head does not name (its write was cut off before the head's): kept, after the others, oldest first
    items.push(...[...byId.values()].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id)));
    const doc: Doc = { $axf: SCHEMA, rev: head.rev, items };
    const parts = await each(head.parts, (k) => state().get(partRow(k)));
    head.parts.forEach((k, i) => { const p = parts[i]; if (isObj(p) && 'value' in p) doc[k] = p.value; });
    // what is remembered is what the rows hold, so a normalizer's fill-ins are written with the next save
    const held = { items: new Map(items.map((it) => [it.id, JSON.stringify(it)])), parts: new Map(partsOf(doc).map((k) => [k, JSON.stringify(doc[k])])) };
    const out = (o.normalize ?? normalize)(clone(doc));
    out.$axf = SCHEMA;
    out.rev = head.rev;
    last = { rev: head.rev, doc: JSON.stringify(out), ...held };
    return clone(out);
  };

  /** The rows a save of `doc` changes, the head last; the document's test-log events become their rows. */
  const saveOps = async (doc: Doc): Promise<{ ops: Op[]; next: Doc; index: Row[] | null }> => {
    if (!isObj(doc) || !Array.isArray(doc.items)) throw new StoreError('invalid', 'a store document has its items');
    await recover();
    const head = await headOf();
    if ((Number(doc.rev) || 0) !== head.rev) throw new StoreError('conflict', `the plans changed since they were read (revision ${Number(doc.rev) || 0}, now ${head.rev}): read them again`);
    if (!last || last.rev !== head.rev) await read();
    const was = last!;
    const ops: Op[] = [];
    const seen = new Set<string>();
    for (const it of doc.items) {
      if (!isObj(it) || typeof it.id !== 'string' || !it.id) throw new StoreError('invalid', 'every plan has an id');
      if (seen.has(it.id)) throw new StoreError('invalid', `two plans have the id "${it.id}"`);
      seen.add(it.id);
      if (was.items.get(it.id) !== JSON.stringify(it)) ops.push({ t: T_ITEMS, op: 'put', row: rowKey(it.id), data: it });
    }
    for (const id of was.items.keys()) if (!seen.has(id)) ops.push({ t: T_ITEMS, op: 'delete', row: rowKey(id) });
    const parts = partsOf(doc);
    for (const k of parts) if (was.parts.get(k) !== JSON.stringify(doc[k])) ops.push({ t: T_STATE, op: 'put', row: partRow(k), data: { key: k, value: doc[k] } });
    for (const k of new Set([...was.parts.keys(), ...head.parts])) if (!parts.includes(k)) ops.push({ t: T_STATE, op: 'delete', row: partRow(k) });

    // the test-log events this change left on the document: one row per run, written with it
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entries: Array<Record<string, any>> = Array.isArray(doc._log) ? doc._log : [];
    let index: Row[] | null = null;
    if (entries.length) {
      const runs = new Map<string, Row>();
      for (const e of entries) {
        if (!runs.has(e.run) && !e.start) runs.set(e.run, (await testLogGet(e.run)) ?? {});
        runs.set(e.run, testLogRow(runs.get(e.run) ?? null, e));
      }
      index = (await indexOf(T_TEST_LOG, ROW_TEST_LOG_INDEX, TEST_LOG_LIGHT)).filter((r) => !runs.has(String(r.id)));
      for (const [run, row] of runs) {
        ops.push({ t: T_TEST_LOG, op: 'put', row: rowKey(run), data: row });
        index.push({ ...listed(row, TEST_LOG_LIGHT), events: Array.isArray(row.events) ? row.events.length : 0 });
      }
      ops.push({ t: T_STATE, op: 'put', row: ROW_TEST_LOG_INDEX, data: { rows: index } });
    }

    const next = clone(doc);
    for (const k of Object.keys(next)) if (k.startsWith('_')) delete next[k]; // for one write only: never kept
    next.$axf = SCHEMA;
    next.rev = head.rev + 1;
    ops.push({ t: T_STATE, op: 'put', row: ROW_HEAD, data: { $axf: SCHEMA, rev: next.rev, order: next.items.map((it) => it.id), parts, updatedAt: now() } satisfies Head });
    return { ops, next, index };
  };

  /* ---------------------------------------------------------------- lists (the archive, the test log) */

  /** A table's list: its index row, made again from the rows when it is missing, does not count what the table holds, or was made before rows had their mark. */
  const indexOf = async (t: string, indexRow: string, fields: readonly string[]): Promise<Row[]> => {
    const have = indexes.get(t);
    if (have) return [...have];
    await recover();
    const names = await table(t).rows();
    const saved = (await state().get(indexRow)) as { rows?: unknown } | null;
    let rows = isObj(saved) && Array.isArray(saved.rows) ? (saved.rows.filter(isObj) as Row[]) : null;
    if (!rows || rows.length !== names.length || rows.some((r) => typeof r[SUM_FIELD] !== 'string')) {
      const got = await each(names, (r) => table(t).get(r));
      rows = got.filter(isObj).filter((r) => typeof r.id === 'string' && r.id).map((r) => ({ ...listed(r, fields), ...(t === T_TEST_LOG ? { events: Array.isArray(r.events) ? r.events.length : 0 } : {}) }));
      await state().put(indexRow, { rows });
    }
    indexes.set(t, rows);
    return [...rows];
  };

  const rowOf = async (t: string, id: string): Promise<Row | null> => {
    if (typeof id !== 'string' || !id) return null;
    await recover();
    const r = await table(t).get(rowKey(id));
    return isObj(r) && r.id === id ? r : null;
  };

  const archiveGet = (id: string) => rowOf(T_ARCHIVE, id);
  const testLogGet = (run: string) => rowOf(T_TEST_LOG, run);

  const archiveList = async (q: ArchiveQuery = {}): Promise<ArchiveList> => {
    let rows = (await indexOf(T_ARCHIVE, ROW_ARCHIVE_INDEX, ARCHIVE_LIGHT)).sort((a, b) => String(b.archivedAt ?? '').localeCompare(String(a.archivedAt ?? '')));
    const counts: ArchiveList['counts'] = { sourceSet: {}, kind: {} };
    for (const r of rows) for (const f of ['sourceSet', 'kind'] as const) { const v = String(r[f] ?? ''); counts[f][v] = (counts[f][v] ?? 0) + 1; }
    if (q.source) rows = rows.filter((r) => r.sourceSet === q.source);
    if (q.kind) rows = rows.filter((r) => r.kind === q.kind);
    const words = fold(q.q).split(' ').filter(Boolean);
    if (words.length) rows = rows.filter((r) => { const hay = fold(`${r.title ?? ''} ${r.reason ?? ''} ${r.sourceId ?? ''} ${isObj(r.plan) ? r.plan.title ?? '' : ''}`); return words.every((w) => hay.includes(w)); });
    const order = q.order || '-archivedAt';
    const key = order.replace(/^-/, '');
    const down = order.startsWith('-');
    if (ARCHIVE_LIGHT.includes(key) && key !== 'archivedAt') {
      rows.sort((a, b) => String(a[key] ?? '').toLowerCase().localeCompare(String(b[key] ?? '').toLowerCase()) * (down ? -1 : 1));
    } else if (!down) rows.reverse();
    const limit = Math.max(1, Math.min(Math.floor(Number(q.limit) || 100), 500));
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
    return { rows: rows.slice(offset, offset + limit), total: rows.length, offset, limit, counts };
  };

  const testLogList = async (q: TestLogQuery = {}) => {
    let rows = (await indexOf(T_TEST_LOG, ROW_TEST_LOG_INDEX, TEST_LOG_LIGHT)).sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')));
    if (q.build) rows = rows.filter((r) => r.build === q.build);
    if (q.state) rows = rows.filter((r) => r.state === q.state);
    const limit = Math.max(1, Math.min(Math.floor(Number(q.limit) || 50), 500));
    return { rows: rows.slice(0, limit), total: rows.length };
  };

  /* ---------------------------------------------------------------- writes */

  const done = (next: Doc, index: Row[] | null) => {
    remember(next);
    if (index) indexes.set(T_TEST_LOG, index);
  };

  const saveNow = async (doc: Doc): Promise<Doc> => {
    const { ops, next, index } = await saveOps(doc);
    await write(ops);
    done(next, index);
    return clone(next);
  };

  const moveNow = async (doc: Doc | null, put: readonly Row[], remove: readonly string[], runs: readonly Row[] = []): Promise<Doc | null> => {
    for (const r of put) if (!isObj(r) || typeof r.id !== 'string' || !r.id) throw new StoreError('invalid', 'every archived row has an id');
    for (const r of runs) if (!isObj(r) || typeof r.id !== 'string' || !r.id) throw new StoreError('invalid', 'every test run has an id');
    const saved = doc ? await saveOps(doc) : null;
    // test runs written whole: over the list this same write may have made (a run is one row, the last one given wins)
    const ran = new Set(runs.map((r) => String(r.id)));
    const logIndex = runs.length
      ? [...(saved?.index ?? (await indexOf(T_TEST_LOG, ROW_TEST_LOG_INDEX, TEST_LOG_LIGHT))).filter((r) => !ran.has(String(r.id))), ...runs.map((r) => ({ ...listed(r, TEST_LOG_LIGHT), events: Array.isArray(r.events) ? r.events.length : 0 }))]
      : null;
    const gone = new Set<string>([...remove, ...put.map((r) => String(r.id))]);
    const index = [...(await indexOf(T_ARCHIVE, ROW_ARCHIVE_INDEX, ARCHIVE_LIGHT)).filter((r) => !gone.has(String(r.id))), ...put.map((r) => listed(r, ARCHIVE_LIGHT))];
    const ops: Op[] = [
      // the archive first and the head last: until the head is written the journal says the write is not over
      ...put.map((r): Op => ({ t: T_ARCHIVE, op: 'put', row: rowKey(String(r.id)), data: r })),
      ...remove.filter((id) => !put.some((r) => r.id === id)).map((id): Op => ({ t: T_ARCHIVE, op: 'delete', row: rowKey(id) })),
      ...(put.length || remove.length ? [{ t: T_STATE, op: 'put', row: ROW_ARCHIVE_INDEX, data: { rows: index } } as Op] : []),
      ...(saved ? saved.ops.slice(0, -1) : []),
      ...runs.map((r): Op => ({ t: T_TEST_LOG, op: 'put', row: rowKey(String(r.id)), data: r })),
      ...(logIndex ? [{ t: T_STATE, op: 'put', row: ROW_TEST_LOG_INDEX, data: { rows: logIndex } } as Op] : []),
      ...(saved ? saved.ops.slice(-1) : []), // the head, last
    ];
    await write(ops);
    if (put.length || remove.length) indexes.set(T_ARCHIVE, index);
    if (saved) done(saved.next, saved.index);
    if (logIndex) indexes.set(T_TEST_LOG, logIndex);
    return saved ? clone(saved.next) : null;
  };

  /* ---------------------------------------------------------------- the numbers Brett sets */

  const knobs = async (): Promise<Record<string, number>> => {
    const all = await ctx.settings.all();
    return Object.fromEntries(KNOBS.map((k) => [k.key, knobRead(k, all[k.key])]));
  };

  const knobLog = async (): Promise<KnobChange[]> => {
    const r = (await state().get(ROW_KNOB_LOG)) as { changes?: unknown } | null;
    return isObj(r) && Array.isArray(r.changes) ? (r.changes.filter(isObj) as unknown as KnobChange[]) : [];
  };

  const setKnob = (key: string, value: unknown, by = '', why = ''): Promise<KnobChange> => inTurn(async () => {
    const k = knobOf(key);
    if (!k) throw new StoreError('invalid', `"${key}" is not a Build Studio setting (${KNOBS.map((x) => x.key).join(', ')})`);
    const to = knobValue(k, value);
    if (to === null) throw new StoreError('invalid', `${k.label} is a whole number from ${k.min} to ${k.max}`);
    const from = knobRead(k, await ctx.settings.get(k.key));
    const change: KnobChange = { key: k.key, from, to, by: text(by, 120), at: now(), why: text(why, 400) };
    if (to === k.default) await ctx.settings.reset(k.key); // a setting on its default has no row
    else await ctx.settings.set(k.key, to);
    if (from !== to) await state().put(ROW_KNOB_LOG, { changes: [...(await knobLog()), change].slice(-KNOB_LOG_MAX) });
    return change;
  });

  /* ---------------------------------------------------------------- the switch: RunPod slots or VPS slots */

  const switchRow = async (): Promise<Row> => { const r = await state().get(ROW_SLOTS_SWITCH); return isObj(r) ? r : {}; };
  const slotsSwitch = async (): Promise<SlotsSwitch> => normSlotsSwitch(await switchRow());
  const slotsSwitchLog = async (): Promise<SlotsSwitchChange[]> => logOf((await switchRow()).log);

  const setSlotsSwitch = (patch: Record<string, unknown>, by = '', why = '') => inTurn(async () => {
    const row = await switchRow();
    let out: { next: SlotsSwitch; changes: SlotsSwitchChange[] };
    try { out = changeSlotsSwitch(normSlotsSwitch(row), patch, { by, why, at: now() }); } catch (e) { throw new StoreError('invalid', (e as Error).message); }
    if (out.changes.length) await state().put(ROW_SLOTS_SWITCH, { ...out.next, log: logOf(row.log, out.changes) });
    return { switch: out.next, changes: out.changes };
  });

  const slotsDay = async (day: string): Promise<SlotsDay> => dayOfRow(await state().get(ROW_SLOTS_DAY), day);

  const slotsDayUpdate = (day: string, total: number | null, u: { noticed?: boolean } = {}) => inTurn(async () => {
    const raw = await state().get(ROW_SLOTS_DAY);
    const was = dayOfRow(raw, day);
    const next = dayOfRow(raw, day, total);
    const first = u.noticed === true && !was.noticed;
    if (first) next.noticed = true;
    // written when the day is new, the notice was given, or a cent more was spent: not at every look
    const kept = isObj(raw) && raw.day === day && typeof raw.base === 'number';
    if (!kept || first || next.base !== was.base || Math.abs(next.spent - was.spent) >= 0.01) {
      // a day that was never looked at with a total has no base to keep yet
      if (total !== null || first || kept) await state().put(ROW_SLOTS_DAY, total === null && !kept ? { day: next.day, spent: next.spent, noticed: next.noticed } : { ...next });
    }
    return { day: next, first };
  });

  /* ---------------------------------------------------------------- the slot limit's setting; the pool's and the runs' tables */

  const slotSetting = async (): Promise<unknown> => { const r = await state().get(ROW_SLOT_SETTING); return isObj(r) ? r : null; };
  const setSlotSetting = (setting: { mode: string; slots: number | null; by?: string; at?: string }) => inTurn(async () => {
    const own = setting?.mode === 'own' && Number.isInteger(setting.slots) && (setting.slots as number) >= 1;
    if (!own) { await state().delete(ROW_SLOT_SETTING); return; }   // automatic is how it starts out: no row
    await state().put(ROW_SLOT_SETTING, { mode: 'own', slots: setting.slots, by: text(setting.by, 120), at: text(setting.at, 40) || now() });
  });

  return Object.freeze({
    slotSetting, setSlotSetting, podsTable: () => table(T_BUILD_PODS), runsTable: () => table(T_STEP_RUNS), checkTable: () => table(T_RUNPOD_CHECK),
    load: () => inTurn(read),
    save: (doc: Doc) => inTurn(() => saveNow(doc)),
    change: <T>(fn: (doc: Doc) => T | Promise<T>) => inTurn(async () => {
      const doc = await read();
      const out = await fn(doc);
      await saveNow(doc);
      return out;
    }),
    move: (doc: Doc | null, put: readonly Row[] = [], remove: readonly string[] = [], runs: readonly Row[] = []) => inTurn(() => moveNow(doc, put, remove, runs)),
    archiveGet: (id: string) => inTurn(() => archiveGet(id)),
    archiveList: (q?: ArchiveQuery) => inTurn(() => archiveList(q)),
    testLogGet: (run: string) => inTurn(() => testLogGet(run)),
    testLogList: (q?: TestLogQuery) => inTurn(() => testLogList(q)),
    knobs, setKnob, knobLog, slotsSwitch, setSlotsSwitch, slotsSwitchLog, slotsDay, slotsDayUpdate, forget,
  });
}
