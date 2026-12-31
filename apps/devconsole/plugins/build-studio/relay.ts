/**
 * The hand-over relay (build-studio-handover@1): reads the old Build Studio and tells this one, through the shell.
 *
 * The plugin reaches nothing but its own tables, so something has to carry what the old Build Studio holds to it.
 * This is that carrier, and it is not part of the plugin's running code: it is run by hand or on a timer, on any
 * machine that reaches both sides.
 *
 *   npx -y tsx relay.ts status  --to <this console>
 *   npx -y tsx relay.ts sync    --from-data <the data service> [--from <the old console>] --to <this console> [--quick]
 *                                 (--quick, the timer's: an archived row that is here already is not read again)
 *   npx -y tsx relay.ts compare --from-data … --to …                every id, count and content, there against here
 *   npx -y tsx relay.ts watch   --from-data … --to … [--every 60]   a reading every minute, until the switch
 *   npx -y tsx relay.ts take    --from-data … --from … --to … [--yes] [--why …]  one more reading, then the switch
 *   npx -y tsx relay.ts release --to … [--yes] [--why …]            hand the driver back; prints what was moved here
 *
 * Where it reads. The old Build Studio's rows are in Postgres behind the data service (data-store@1), and that is
 * where the relay reads them (`--from-data`): the store document (every plan and build with its steps, the brake,
 * the app list and the undo list), every archived row, every test run, and the fix library where the old pipeline
 * keeps one. It works with the old console stopped. The old console's own read-only answers (`--from`) are the
 * other way in: they say what its pipeline is doing (the switch asks), and they are enough for a reading when the
 * data service is not given, without the undo list (those answers give only its size).
 * It only reads there (GET): it never writes to the old console or to its rows.
 *
 * Where it writes. To this console it only runs Build Studio's commands (`POST api/shell/run`). A reading goes in
 * messages of at most `MESSAGE_MAX` (56 KB), which fit the console's door on either limit (1 MB a message on
 * `/api/shell/run` since Dec 30 2026, 64 KB before): the plans that are missing or changed a few at a
 * time, the archive a page at a time, and anything bigger than one message (one build of the real store is 1.7 MB)
 * in pieces that this Build Studio puts together (`importer.ts`). The last message of the plans names every plan
 * with its mark, so the copy is whole or not at all, and a reading of a store that did not change is one message.
 * It keeps nothing on a disk: which rows are already here is asked of this console every time; while it watches it
 * remembers, in memory, the rows it read (by the data service's tag for each), so an unchanged row is not read again.
 *
 * Sign-in: nothing is saved; each side's comes from the environment when the command is run.
 *   BUILD_STUDIO_DATA_AUTH   the `Authorization` value for the data service
 *   BUILD_STUDIO_FROM_AUTH   the `Authorization` value for the old console
 *   BUILD_STUDIO_TO_WALL     this console is behind axHub's sign-in wall: the wall's secret, to sign each request as
 *                            `--as <name>` (default relay), the way axHub signs a person's
 *   BUILD_STUDIO_TO_AUTH     an `Authorization` value instead, for a console that takes one
 */
import { PAGE_MAX, PIECES_MAX, fixLibrarySum, itemSum } from './importer';
import { canon, mark, sumOf } from './rows';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

/** The doors the relay goes through. Tests hand in their own. */
export interface RelayIo {
  /** GET a path of the old Build Studio's read-only answers; absent = the old console was not given */
  get?(path: string): Promise<Rec>;
  /** GET a path of the data service (`plugins/build-studio/store.json`, `plugins?prefix=…`); absent = not given */
  data?(path: string): Promise<Rec>;
  /** run a command of this console's shell */
  run(command: string, args?: Rec): Promise<Rec>;
  log?(line: string): void;
  /** the most bytes one message to this console may be (its door's limit, less room for the envelope) */
  limit?: number;
  /** what is remembered between two readings of one watch: rows read from the data service, by their tag */
  memory?: Map<string, { tag: string; row: Rec }>;
}

export const OLD_PATH = 'api/plugins/build-studio';
/** Where the old Build Studio's rows are in the data service, and where the old pipeline keeps a fix library. */
export const DATA = Object.freeze({ ns: 'plugins', store: 'build-studio/store.json', archive: 'build-studio/archive/', archiveRows: 'build_studio_archive', testLog: 'build-studio/test-log/', fixLibrary: 'pipeline-v1/fix-library/' });
/**
 * A message is kept under this. The console's door takes 1 MB a message on `/api/shell/run` (64 KB before Dec 30
 * 2026); the relay stays under the old limit, so it fits a console on either.
 */
export const MESSAGE_MAX = 56 * 1024;
const SYNC = 'build-studio.driver.sync';
const LIST = 500;
const AT_ONCE = 8;

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const bytes = (v: unknown): number => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)).length;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

async function pages(get: (offset: number) => Promise<{ rows: Rec[]; total: number }>): Promise<Rec[]> {
  const out: Rec[] = [];
  for (;;) {
    const page = await get(out.length);
    out.push(...page.rows);
    if (!page.rows.length || out.length >= page.total) return out;
  }
}

/** On an archived row of a quick reading that was named and not read (it is here already under its id). */
export const NOT_READ = '_notRead';

/** Run `fn` over every value, a few at a time, results in order. */
async function each<A, B>(list: readonly A[], fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(list.length);
  let next = 0;
  const run = async () => { for (let i = next++; i < list.length; i = next++) out[i] = await fn(list[i]!); };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, run));
  return out;
}

const must = (r: Rec, what: string): Rec => {
  if (!r || r.ok === false) throw new Error(`${what}: ${String(r?.message ?? r?.code ?? 'no answer')}`);
  return r;
};

/* ================================================================== reading the old Build Studio */

/** What the old Build Studio holds, as it was read. */
export interface OldReading {
  /** where the rows were read: the data service (everything) or the old console's answers (no undo list) */
  source: 'data' | 'console';
  /** every plan and build as the old one holds it, in its order */
  items: Rec[];
  control: Rec | null;
  testControl: Rec | null;
  apps: Rec[] | null;
  /** the undo list; null = this source does not give it */
  undo: Rec[] | null;
  /** how many removals the old one says it can undo (the old console's answer gives only this) */
  undoSize: number;
  fixLibrary: Rec[];
  /** rules the old store still holds: not brought (they are in the framework's one rules store now) */
  rules: number;
  pipeline: Rec;
  archive: Rec[];
  testLog: Rec[];
}

/**
 * Every record of the data service under a prefix: its path and its tag (which changes when the record does).
 *
 * The list is counted against the total the service gives with it. The service's list was seen to leave rows out
 * at the edge of a page (1,998 listed of 2,000, Dec 25 2026), so a short list is never taken: the ids are read from
 * the service's row query instead (`table`, when the prefix has one), and when that is short too, nothing is read.
 */
async function listed(data: NonNullable<RelayIo['data']>, prefix: string, table = ''): Promise<Array<{ path: string; tag: string }>> {
  const out: Array<{ path: string; tag: string }> = [];
  let after = '';
  let total = 0;
  for (;;) {
    const r = await data(`${DATA.ns}?prefix=${encodeURIComponent(prefix)}&limit=${LIST}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    if (!isObj(r) || !Array.isArray(r.items)) throw new Error(`the data service did not list ${prefix}${isObj(r) && r.message ? ` (${String(r.message)})` : ''}`);
    total = Number(r.total) || 0;
    for (const i of r.items as Rec[]) if (isObj(i) && typeof i.path === 'string' && i.deleted !== true) out.push({ path: i.path, tag: String(i.etag ?? '') });
    if (!r.items.length || !r.next || r.next === after) break;
    after = String(r.next);
  }
  if (out.length === total && new Set(out.map((x) => x.path)).size === total) return out;
  if (table) {
    const tags = new Map(out.map((x) => [x.path, x.tag]));
    const rows: Rec[] = [];
    let all = 0;
    for (;;) {
      const r = await data(`rows/${table}?fields=id&order=id&limit=${LIST}&offset=${rows.length}`);
      if (!isObj(r) || !Array.isArray(r.rows)) break;
      all = Number(r.total) || 0;
      rows.push(...(r.rows as Rec[]));
      if (!r.rows.length || rows.length >= all) break;
    }
    const paths = [...new Set(rows.map((x) => (typeof x._path === 'string' && x._path ? x._path : `${prefix}${String(x.id)}.json`)))];
    if (rows.length === all && paths.length === all && all >= total) return paths.map((path) => ({ path, tag: tags.get(path) ?? '' }));
  }
  throw new Error(`the data service lists ${out.length} of the ${total} records under ${prefix}: nothing was read, so nothing is lost by a short list`);
}

/** Every row under a prefix, whole. A row whose tag did not change since it was last read is not read again. A row that is listed and cannot be read stops the reading: none is ever left out. */
async function rowsUnder(io: RelayIo, prefix: string, table = '', skip?: ReadonlySet<string>): Promise<Rec[]> {
  const data = io.data!;
  const list = await listed(data, prefix, table);
  const got = await each(list, async (l) => {
    // a quick reading: a row that is here already under its id is named, not read (`compare` reads every row)
    const named = l.path.slice(prefix.length).replace(/\.json$/, '');
    if (skip?.has(named)) return { id: named, [NOT_READ]: true };
    const known = io.memory?.get(l.path);
    if (known && l.tag && known.tag === l.tag) return known.row;
    const row = await data(`${DATA.ns}/${l.path.split('/').map(encodeURIComponent).join('/')}`);
    if (!isObj(row) || typeof row.id !== 'string' || !row.id) throw new Error(`the data service lists ${l.path} and did not give its row${isObj(row) && row.message ? ` (${String(row.message)})` : ''}: nothing was read`);
    io.memory?.set(l.path, { tag: l.tag, row });
    return row;
  });
  if (io.memory) { const there = new Set(list.map((l) => l.path)); for (const k of [...io.memory.keys()]) if (k.startsWith(prefix) && !there.has(k)) io.memory.delete(k); }
  const ids = new Set(got.map((r) => String(r.id)));
  if (ids.size !== got.length) throw new Error(`the old store holds an id twice under ${prefix}: nothing was read`);
  return got;
}

/** One full reading of the old Build Studio. Nothing is written anywhere. `skipArchive`: archived rows not to read whole (they are here). */
export async function readOld(io: RelayIo, o: { skipArchive?: ReadonlySet<string> } = {}): Promise<OldReading> {
  if (!io.data && !io.get) throw new Error('say where the old Build Studio is: --from-data <the data service> or --from <the old console>');
  // what its pipeline is doing is asked of the old console itself; one that does not answer is "unknown"
  let pipeline: Rec = { id: '', label: '', state: 'unknown' };
  let shown: Rec | null = null;
  if (io.get) {
    try { shown = await io.get('state'); if (isObj(shown.pipeline)) pipeline = shown.pipeline; } catch (e) { if (!io.data) throw e; io.log?.(`the old console did not answer (${e instanceof Error ? e.message : String(e)}): its pipeline is read as unknown`); }
  }
  if (io.data) {
    const doc = await io.data(`${DATA.ns}/${DATA.store}`);
    if (!isObj(doc) || !Array.isArray(doc.items)) throw new Error(`the data service did not answer with the old Build Studio's store${isObj(doc) && doc.message ? ` (${String(doc.message)})` : ''}`);
    const archive = await rowsUnder(io, DATA.archive, DATA.archiveRows, o.skipArchive);
    const testLog = await rowsUnder(io, DATA.testLog);
    const lib = await listed(io.data, DATA.fixLibrary);
    const fixLibrary = await each(lib, async (l) => {
      const body = await io.data!(`${DATA.ns}/${l.path.split('/').map(encodeURIComponent).join('/')}`);
      return { id: l.path.slice(DATA.fixLibrary.length), ...(isObj(body) ? body : { text: String(body ?? '') }) };
    });
    const undo: Rec[] = (Array.isArray(doc.undo) ? doc.undo : []).filter(isObj);
    return {
      source: 'data', items: doc.items.filter(isObj), control: isObj(doc.control) ? doc.control : null, testControl: isObj(doc.laneControl) && isObj(doc.laneControl.test) ? doc.laneControl.test : null,
      apps: Array.isArray(doc.apps) ? doc.apps : null, undo, undoSize: undo.length, fixLibrary, rules: Array.isArray(doc.rules) ? doc.rules.length : 0, pipeline, archive, testLog,
    };
  }
  const get = io.get!;
  const state = shown ?? (await get('state'));
  if (!Array.isArray(state.items)) throw new Error('the old Build Studio did not answer with its plans');
  let archiveTotal = 0;
  const index = await pages(async (offset) => { const r = await get(`archive?limit=${LIST}&offset=${offset}`); archiveTotal = Number(r.total) || 0; return { rows: r.rows ?? [], total: archiveTotal }; });
  if (index.length !== archiveTotal || new Set(index.map((r) => String(r.id))).size !== archiveTotal) throw new Error(`the old console lists ${index.length} of its ${archiveTotal} archived rows: nothing was read`);
  const whole = (row: unknown, what: string): Rec => { if (!isObj(row) || typeof row.id !== 'string' || !row.id) throw new Error(`the old console lists ${what} and did not give it: nothing was read`); return row; };
  const archive = await each(index, async (r) => whole((await get(`archive/${encodeURIComponent(String(r.id))}`)).row, `the archived row ${String(r.id)}`));
  const listedRuns = await get(`test-log?limit=${LIST}`);
  const runs: Rec[] = listedRuns.rows ?? [];
  if (runs.length !== (Number(listedRuns.total) || 0)) throw new Error(`the old console lists ${runs.length} of its ${Number(listedRuns.total) || 0} test runs: nothing was read`);
  const testLog = await each(runs, async (r) => whole((await get(`test-log/${encodeURIComponent(String(r.id))}`)).run, `the test run ${String(r.id)}`));
  return {
    source: 'console', items: state.items.filter(isObj), control: isObj(state.control) ? state.control : null, testControl: isObj(state.testControl) ? state.testControl : isObj(state.laneControl) && isObj(state.laneControl.test) ? state.laneControl.test : null,
    apps: Array.isArray(state.apps) ? state.apps : null, undo: null, undoSize: Number(state.undo) || 0, fixLibrary: [], rules: 0, pipeline, archive, testLog,
  };
}

/* ================================================================== telling this Build Studio */

/**
 * Send one reading. One that fits the door goes as it is; a bigger one goes as its text in pieces, in order, and
 * this Build Studio reads it when the last piece is in. A piece that came out of turn starts the reading again, once.
 */
export async function send(io: RelayIo, snapshot: Rec, what: string, by = 'relay'): Promise<Rec> {
  const limit = io.limit ?? MESSAGE_MAX;
  if (bytes({ command: SYNC, args: { snapshot, by } }) <= limit) return must(await io.run(SYNC, { snapshot, by }), what);
  const text = JSON.stringify(snapshot);
  const sum = mark(text);
  const id = `r-${sum}-${text.length.toString(36)}`;
  const room = (t: string) => bytes({ command: SYNC, args: { snapshot: { piece: { id, n: PIECES_MAX, of: PIECES_MAX, text: t, sum } }, by } });
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    let size = Math.min(text.length - at, limit);
    while (size > 1 && room(text.slice(at, at + size)) > limit) size = Math.max(1, Math.floor(size * 0.8));
    parts.push(text.slice(at, at + size));
    at += size;
  }
  if (parts.length > PIECES_MAX) throw new Error(`${what}: it is too big to send (${parts.length} pieces, at most ${PIECES_MAX})`);
  for (let attempt = 0; ; attempt++) {
    let last: Rec = {};
    let again = false;
    for (let n = 1; n <= parts.length; n++) {
      last = await io.run(SYNC, { snapshot: { piece: { id, n, of: parts.length, text: parts[n - 1], sum } }, by });
      if (last?.ok === false && attempt === 0 && /out of turn/.test(String(last.message ?? ''))) { again = true; break; }
      must(last, `${what} (piece ${n} of ${parts.length})`);
    }
    if (!again) return last;
  }
}

/** Rows packed into messages: each under the door's limit and the importer's page; a row too big for one goes alone (in pieces). */
function packed(rows: readonly Rec[], limit: number): Rec[][] {
  const out: Rec[][] = [];
  let page: Rec[] = [];
  let size = 0;
  for (const r of rows) {
    const b = bytes(r) + 1;
    if (page.length && (size + b > limit - 512 || page.length >= PAGE_MAX)) { out.push(page); page = []; size = 0; }
    page.push(r);
    size += b;
  }
  if (page.length) out.push(page);
  return out;
}

export interface SyncResult {
  source: string; plans: number; steps: number; sent: number; building: number; queued: number; archive: number; archived: number; archiveRemoved: number;
  testLog: number; testRuns: number; undo: number | null; fixLibrary: number; pipeline: string; held: Rec | null;
}

/**
 * One full reading of the old Build Studio, sent to this one: the plans that are missing or changed here, then every
 * plan by name (whole or not at all), then only the archived rows and test runs this one does not have as the old
 * one has them, then the list of every archived id so copies of rows that are gone there are removed here.
 */
export async function sync(io: RelayIo, by = 'relay', old?: OldReading, opts: { quick?: boolean } = {}): Promise<SyncResult> {
  const limit = io.limit ?? MESSAGE_MAX;
  // a Build Studio from before readings by name would take "every plan by name" as "no plans": it is never sent one
  const told = await io.run('build-studio.driver');
  if (!Array.isArray(told?.reads) || !told.reads.includes('names') || !told.reads.includes('pieces')) throw new Error('this console\'s Build Studio is older than this relay (it takes no reading by name or in pieces): nothing was sent. Deploy this version there first.');
  const listHere = () => pages(async (offset) => { const r = must(await io.run('build-studio.archive', { limit: LIST, offset }), 'listing the archive here'); return { rows: r.rows ?? [], total: Number(r.total) || 0 }; });
  // a quick reading (the timer's): archived rows that are here already are not read again; an archived row does not change
  const quick = opts.quick === true && !old && !!io.data;
  const hereFirst = quick ? await listHere() : null;
  const o = old ?? (await readOld(io, hereFirst ? { skipArchive: new Set(hereFirst.filter((r) => r.mirror === true).map((r) => String(r.id))) } : {}));
  const ids = o.items.map((it) => String(it.id));
  const sums = Object.fromEntries(o.items.map((it) => [String(it.id), itemSum(it)]));
  const byId = new Map(o.items.map((it) => [String(it.id), it]));
  const named = (): Rec => ({
    state: {
      items: [], ids, sums, pipeline: o.pipeline, ...(o.control ? { control: o.control } : {}), ...(o.testControl ? { testControl: o.testControl } : {}),
      ...(o.apps ? { apps: o.apps } : {}), ...(o.undo ? { undo: o.undo } : {}), ...(o.source === 'data' ? { fixLibrary: o.fixLibrary } : {}),
    },
  });

  let live = await send(io, named(), 'reading the plans', by);
  let sent = 0;
  const want: string[] = Array.isArray(live.read?.want) ? live.read.want : [];
  if (want.length) {
    for (const page of packed(want.map((id) => byId.get(id)!).filter(Boolean), limit)) {
      await send(io, { state: { items: page, more: true } }, `sending ${plural(page.length, 'plan')}`, by);
      sent += page.length;
    }
    live = await send(io, named(), 'reading the plans', by);
    const still: string[] = Array.isArray(live.read?.want) ? live.read.want : [];
    if (still.length) {
      // a plan that does not read back as it was sent: every plan in one whole reading instead (in pieces)
      const all = named().state;
      delete all.ids;
      delete all.sums;
      live = await send(io, { state: { ...all, items: o.items } }, 'reading every plan at once', by);
      sent = o.items.length;
    }
  }

  // the archive: what is here, with the mark of each row; a row is sent when it is not here or holds something else
  const here = hereFirst ?? (await listHere());
  const have = new Map(here.map((r) => [String(r.id), typeof r.sum === 'string' ? r.sum : null]));
  // a row archived here and carried to the old archive by a hand-back is in both: it is read as the copy it now is
  const ownHere = new Set(here.filter((r) => r.mirror !== true).map((r) => String(r.id)));
  const missing = o.archive.filter((r) => { if (r[NOT_READ]) return false; const sum = have.get(String(r.id)); return sum === undefined || (sum !== null && sum !== sumOf(r)) || ownHere.has(String(r.id)); });
  for (const page of packed(missing, limit)) await send(io, { archive: page }, 'reading the archive', by);
  const full = await send(io, { archiveIds: o.archive.map((r) => String(r.id)) }, 'ending the archive reading', by);

  const runsHere = new Map<string, Rec>(((must(await io.run('build-studio.test-log', { limit: LIST }), 'listing the test runs here').rows ?? []) as Rec[]).map((r) => [String(r.id), r]));
  const stale = o.testLog.filter((r) => { const h = runsHere.get(String(r.id)); return !h || (typeof h.sum === 'string' ? h.sum !== sumOf(r) : String(h.updatedAt ?? '') !== String(r.updatedAt ?? '')); });
  for (const page of packed(stale, limit)) await send(io, { testLog: page }, 'reading the test runs', by);

  const out: SyncResult = {
    source: o.source, plans: live.read?.plans ?? 0, steps: o.items.reduce((n, it) => n + (Array.isArray(it.steps) ? it.steps.length : 0), 0), sent, building: live.read?.building ?? 0, queued: live.read?.queued ?? 0,
    archive: o.archive.length, archived: missing.length, archiveRemoved: full.read?.archiveRemoved ?? 0, testLog: o.testLog.length, testRuns: stale.length,
    undo: o.undo ? o.undo.length : null, fixLibrary: o.fixLibrary.length, pipeline: String(o.pipeline?.state ?? 'unknown'), held: isObj(live.read?.held) ? live.read.held : null,
  };
  io.log?.(`read the old Build Studio (${o.source === 'data' ? 'its rows in the data service' : 'its console\'s answers'}): ${plural(out.plans, 'plan and build', 'plans and builds')} (${sent} sent, ${out.building} building, ${out.queued} queued), ${plural(out.archive, 'archived row')} (${out.archived} sent, ${out.archiveRemoved} removed here), ${plural(out.testLog, 'test run')} (${out.testRuns} sent), ${o.undo ? `${plural(o.undo.length, 'removal')} in the undo list` : 'the undo list not read (the old console gives only its size)'}, ${plural(out.fixLibrary, 'fix library entry', 'fix library entries')}; its pipeline is ${out.pipeline}`);
  return out;
}

/* ================================================================== comparing there with here */

export interface CompareLine { what: string; there: number; here: number; same: boolean; detail: string }
export interface CompareResult { ok: boolean; lines: CompareLine[]; differences: string[] }

/** The fields of `there` that `here` does not hold the same, by name (deep, whatever the order of keys). */
function differs(there: Rec, here: Rec, skip: readonly string[] = []): string[] {
  return Object.keys(there).filter((k) => !skip.includes(k) && there[k] !== undefined && canon(there[k]) !== canon(here?.[k]));
}

/** What the new console adds to a plan or a step when it shows it, and the marks of a copy: not content. */
const SHOWN_PLAN = ['statusLabel', 'stage', 'lane', 'moves', 'canEdit', 'canStop', 'canAssign', 'queuedAt', 'groups', 'steps', 'label', 'tone', 'next', 'editable', 'stepsDone', 'models', 'wasSplit'];
const SHOWN_STEP = ['n', 'runsOn'];

/**
 * Every id, count and content of the old Build Studio against this one, after one more reading. Each plan, archived
 * row and test run is read back from this console whole and compared field by field with the old row; nothing is
 * taken on trust from a mark alone. Changes nothing but what a reading changes.
 */
export async function compare(io: RelayIo, by = 'relay'): Promise<CompareResult> {
  const o = await readOld(io);
  const r = await sync(io, by, o);
  const lines: CompareLine[] = [];
  const differences: string[] = [];
  const note = (d: string) => { if (differences.length < 200) differences.push(d); };
  const line = (what: string, there: number, here: number, same: boolean, detail: string) => lines.push({ what, there, here, same, detail });
  const held: Rec = r.held ?? {};

  // plans and builds: the ids in order, then every plan read back whole
  const ids = o.items.map((it) => String(it.id));
  const heldIds: string[] = Array.isArray(held.ids) ? held.ids : [];
  const order = canon(ids) === canon(heldIds);
  if (!order) note(`plans: the ids or their order differ (there ${ids.length}, here ${heldIds.length})`);
  let plansSame = 0;
  let stepsHere = 0;
  let stepsSame = 0;
  const stepsThere = o.items.reduce((n, it) => n + (Array.isArray(it.steps) ? it.steps.filter(isObj).length : 0), 0);
  await each(o.items, async (it) => {
    const got = await io.run('build-studio.plan', { id: String(it.id) });
    const plan: Rec | null = got?.ok !== false && isObj(got.plan) ? got.plan : null;
    if (!plan) { note(`plan ${String(it.id)}: not here`); return; }
    const bad = differs(it, plan, SHOWN_PLAN);
    const there: Rec[] = (Array.isArray(it.steps) ? it.steps : []).filter(isObj);
    const here: Rec[] = Array.isArray(plan.steps) ? plan.steps : [];
    stepsHere += here.length;
    if (there.length !== here.length) bad.push(`steps (${there.length} there, ${here.length} here)`);
    there.forEach((st, i) => { const d = here[i] ? differs(st, here[i]!, SHOWN_STEP) : ['missing']; if (d.length) bad.push(`step ${i + 1}: ${d.join(', ')}`); else stepsSame++; });
    if (bad.length) note(`plan ${String(it.id)}: ${bad.join('; ')}`); else plansSame++;
  });
  line('plans and builds', ids.length, heldIds.length, order && plansSame === ids.length, `${order ? 'same ids in the same order' : 'ids or order differ'}; ${plansSame} of ${ids.length} hold the same`);
  line('steps', stepsThere, stepsHere, stepsThere === stepsHere && stepsSame === stepsThere, `${stepsSame} of ${stepsThere} hold the same`);
  const byStatus = (list: Rec[]) => canon(Object.fromEntries([...new Set(list.map((x) => String(x.status)))].sort().map((s) => [s, list.filter((x) => String(x.status) === s).length])));
  const statusThere = byStatus(o.items);
  const queuedThere = o.items.filter((it) => it.status === 'queued').length;
  if (queuedThere !== r.queued) note(`the queue: ${queuedThere} queued there, ${r.queued} here`);
  line('queue places', queuedThere, r.queued, queuedThere === r.queued, `each build's place is in its row (compared above); by status there: ${statusThere}`);

  // the archive: ids, counts by set and kind, then every row read back whole
  const listHere = await pages(async (offset) => { const a = must(await io.run('build-studio.archive', { limit: LIST, offset }), 'listing the archive here'); return { rows: a.rows ?? [], total: Number(a.total) || 0 }; });
  const idsThere = new Set(o.archive.map((x) => String(x.id)));
  const idsHere = new Set(listHere.map((x) => String(x.id)));
  const lost = [...idsThere].filter((id) => !idsHere.has(id));
  const extra = listHere.filter((x) => x.mirror === true && !idsThere.has(String(x.id))).map((x) => String(x.id));
  const twice = listHere.length - idsHere.size;
  for (const id of lost.slice(0, 20)) note(`archive ${id}: not here`);
  for (const id of extra.slice(0, 20)) note(`archive ${id}: here, read from the old one, and no longer there`);
  if (twice) note(`archive: ${twice} ids are here twice`);
  const sumHere = new Map(listHere.map((x) => [String(x.id), String(x.sum ?? '')]));
  let rowsSame = 0;
  await each(o.archive, async (row) => {
    const id = String(row.id);
    if (!idsHere.has(id)) return;
    const got = await io.run('build-studio.archive.show', { id });
    const back: Rec | null = got?.ok !== false && isObj(got.row) && got.row.id === id ? got.row : null;
    const bad = back ? differs(row, back) : ['could not be read back'];
    if (back && sumHere.get(id) !== sumOf(row)) bad.push('its mark in the list');
    if (bad.length) note(`archive ${id}: ${bad.join(', ')}`); else rowsSame++;
  });
  const madeHere = listHere.filter((x) => x.mirror !== true).length;
  const groups = (list: Rec[]) => canon(Object.fromEntries([...new Set(list.map((x) => `${String(x.sourceSet ?? '')}/${String(x.kind ?? '')}`))].sort().map((g) => [g, list.filter((x) => `${String(x.sourceSet ?? '')}/${String(x.kind ?? '')}` === g).length])));
  const groupsSame = groups(o.archive) === groups(listHere.filter((x) => x.mirror === true));
  if (!groupsSame) note('archive: the counts by set and kind differ');
  line('archived rows', o.archive.length, listHere.length - madeHere, !lost.length && !extra.length && !twice && groupsSame && rowsSame === o.archive.length, `${lost.length} missing here, ${extra.length} here that are gone there, ${twice} twice; ${rowsSame} of ${o.archive.length} hold the same${madeHere ? `; ${madeHere} more were archived here` : ''}`);

  // test runs
  const runsHere: Rec[] = must(await io.run('build-studio.test-log', { limit: LIST }), 'listing the test runs here').rows ?? [];
  let runsSame = 0;
  await each(o.testLog, async (run) => {
    const got = await io.run('build-studio.test-log.run', { id: String(run.id) });
    const back: Rec | null = got?.ok !== false && isObj(got.run) ? got.run : null;
    const bad = back ? differs(run, back) : ['not here'];
    if (bad.length) note(`test run ${String(run.id)}: ${bad.join(', ')}`); else runsSame++;
  });
  line('test runs', o.testLog.length, runsHere.length, runsSame === o.testLog.length && runsHere.length >= o.testLog.length, `${runsSame} of ${o.testLog.length} hold the same`);

  // the undo list, the apps and the fix library: what this console says it holds after the reading
  if (o.undo) {
    const same = held.undo?.n === o.undo.length && held.undo?.sum === mark(canon(o.undo));
    if (!same) note('the undo list differs');
    line('undo list', o.undo.length, Number(held.undo?.n ?? 0), same, same ? 'holds the same' : 'differs');
  } else line('undo list', o.undoSize, Number(held.undo?.n ?? 0), false, 'not read: the old console gives only its size (read the data service to bring it)');
  const appsThere: string[] = (o.apps ?? []).filter(isObj).map((a) => String(a.id));
  const appsHere: string[] = Array.isArray(held.apps) ? held.apps : [];
  const appsLost = appsThere.filter((id) => !appsHere.includes(id));
  if (appsLost.length) note(`apps not here: ${appsLost.join(', ')}`);
  line('apps', appsThere.length, appsHere.length, !appsLost.length, appsLost.length ? `${appsLost.length} missing here` : `every app there is here${appsHere.length > appsThere.length ? ` (${appsHere.length - appsThere.length} more are this console's own)` : ''}`);
  const libSame = o.source !== 'data' || (held.fixLibrary?.n === o.fixLibrary.length && held.fixLibrary?.sum === fixLibrarySum(o.fixLibrary));
  if (!libSame) note('the fix library differs');
  line('fix library', o.fixLibrary.length, Number(held.fixLibrary?.n ?? 0), libSame, o.source !== 'data' ? 'not read (only the data service has it)' : o.fixLibrary.length ? 'every entry there was read into the Fix Library here' : 'the old one keeps none: there was nothing to bring');
  if (o.rules) lines.push({ what: 'rules (not brought)', there: o.rules, here: 0, same: true, detail: 'they are in the framework\'s one rules store now, not in Build Studio' });

  const ok = lines.every((l) => l.same);
  for (const l of lines) io.log?.(`${l.same ? 'same  ' : 'DIFFER'}  ${l.what}: ${l.there} there, ${l.here} here; ${l.detail}`);
  for (const d of differences.slice(0, 40)) io.log?.(`  ${d}`);
  if (differences.length > 40) io.log?.(`  … and ${differences.length - 40} more`);
  io.log?.(ok ? 'Nothing lost, nothing twice: this Build Studio holds what the old one holds.' : 'They differ: see the lines above.');
  return { ok, lines, differences };
}

/* ================================================================== the switch */

/** One more reading, then the switch. Without `yes` it only says what would happen. */
export async function take(io: RelayIo, o: { yes?: boolean; by?: string; why?: string } = {}): Promise<Rec> {
  await sync(io, o.by ?? 'relay');
  const r = await io.run('build-studio.driver.take', { confirm: o.yes === true, by: o.by ?? 'relay', why: o.why ?? '' });
  io.log?.(String(r.said ?? r.message ?? ''));
  return r;
}

/** Hand the driver back. The answer lists what was made or moved here, for the old one. */
export async function release(io: RelayIo, o: { yes?: boolean; by?: string; why?: string } = {}): Promise<Rec> {
  const r = await io.run('build-studio.driver.release', { confirm: o.yes === true, by: o.by ?? 'relay', why: o.why ?? '' });
  io.log?.(String(r.said ?? r.message ?? ''));
  for (const c of (r.export?.changed ?? []) as Rec[]) io.log?.(`  ${c.change}: ${c.title} (${c.status}) ${c.id}`);
  return r;
}

/**
 * A reading every `every` seconds, so the copy stays fresh, until the switch: once this Build Studio drives, there is
 * one store in use (this one) and the relay stops by itself. A reading that fails is said and tried again next time.
 * `rounds` ends it sooner (tests).
 */
export async function watch(io: RelayIo, o: { every?: number; by?: string; rounds?: number; quick?: boolean; wait?: (ms: number) => Promise<void> } = {}): Promise<number> {
  const every = Math.max(15, Number(o.every) || 60) * 1000;
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const mine: RelayIo = { ...io, memory: io.memory ?? new Map() };
  for (let round = 1; ; round++) {
    try {
      const d = await mine.run('build-studio.driver');
      if (d?.driver?.on === true) { mine.log?.('This Build Studio drives the builds now: the copy is over, and the old rows stay as they are.'); return round - 1; }
      await sync(mine, o.by ?? 'relay', undefined, { quick: o.quick === true });
    } catch (e) { mine.log?.(`not read: ${e instanceof Error ? e.message : String(e)}`); }
    if (o.rounds && round >= o.rounds) return round;
    await wait(every);
  }
}

/* ================================================================== the doors over HTTP */

/**
 * The headers axHub's sign-in wall puts on a request for a signed-in person, made with the wall's secret
 * (`v1.<seconds>.<HMAC-SHA256 of v1|seconds|user|role|perms|host>`). The scheme is the host's (`server/host.ts`); a
 * plugin's folder imports nothing outside itself, so it is written out here, and the store's test fails when the
 * host's own check does not take what this makes.
 */
export async function wallHeaders(wallKey: string, host: string, name = 'relay', atMs = Date.now()): Promise<Rec> {
  const role = 'admin';
  const perms = '';
  const ts = Math.floor(atMs / 1000);
  const enc = new TextEncoder();
  const subtle = (globalThis as any).crypto.subtle;
  const key = await subtle.importKey('raw', enc.encode(wallKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign('HMAC', key, enc.encode(`v1|${ts}|${name}|${role}|${perms}|${host.toLowerCase()}`)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { 'x-auth-via': 'session', 'x-auth-user': name, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': `v1.${ts}.${hex}` };
}

export function httpIo(o: { from?: string; fromData?: string; to?: string; as?: string }, env: Rec = {}, log: (line: string) => void = () => undefined): RelayIo {
  const base = (u: string) => u.replace(/\/+$/, '');
  const auth = (v: unknown): Rec => (typeof v === 'string' && v ? { authorization: v } : {});
  const read = async (url: string, headers: Rec, what: string): Promise<Rec> => {
    const res = await fetch(url, { headers: { accept: 'application/json', ...headers } });
    if (!res.ok) throw new Error(`${what} answered ${res.status} for ${url.replace(/^https?:\/\/[^/]+\//, '')}`);
    return (await res.json()) as Rec;
  };
  const io: RelayIo = {
    log,
    async run(command, args = {}) {
      if (!o.to) throw new Error('say where this console is: --to <url>');
      const wallKey = typeof env.BUILD_STUDIO_TO_WALL === 'string' ? env.BUILD_STUDIO_TO_WALL : '';
      const signed = wallKey ? await wallHeaders(wallKey, new URL(o.to).host, o.as || 'relay') : auth(env.BUILD_STUDIO_TO_AUTH);
      const res = await fetch(`${base(o.to)}/api/shell/run`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...signed }, body: JSON.stringify({ command, args }) });
      const body = (await res.json().catch(() => null)) as Rec | null;
      if (!body) throw new Error(`this console answered ${res.status} for ${command}`);
      return body;
    },
  };
  if (o.from) io.get = (path) => read(`${base(o.from!)}/${OLD_PATH}/${path}`, auth(env.BUILD_STUDIO_FROM_AUTH), 'the old console');
  if (o.fromData) io.data = (path) => read(`${base(o.fromData!)}/v1/${path}`, auth(env.BUILD_STUDIO_DATA_AUTH), 'the data service');
  return io;
}

/** The command line. Returns the exit code. */
export async function main(argv: string[], env: Rec = {}, log: (line: string) => void = () => undefined): Promise<number> {
  const [verb = '', ...rest] = argv;
  const opt = (name: string): string => { const i = rest.indexOf(`--${name}`); return i >= 0 ? String(rest[i + 1] ?? '') : ''; };
  const io = httpIo({ from: opt('from'), fromData: opt('from-data'), to: opt('to'), as: opt('as') }, env, log);
  const o = { yes: rest.includes('--yes'), by: opt('by') || 'relay', why: opt('why') };
  try {
    if (verb === 'status') { log(String((await io.run('build-studio.driver')).said ?? '')); return 0; }
    if (verb === 'sync') { await sync(io, o.by, undefined, { quick: rest.includes('--quick') }); return 0; }
    if (verb === 'compare') return (await compare(io, o.by)).ok ? 0 : 1;
    if (verb === 'take') return (await take(io, o)).ok === false ? 1 : 0;
    if (verb === 'release') return (await release(io, o)).ok === false ? 1 : 0;
    if (verb === 'watch') { await watch(io, { every: Number(opt('every')) || 60, by: o.by, rounds: Number(opt('rounds')) || 0, quick: rest.includes('--quick') }); return 0; }
    log('relay.ts status | sync | compare | watch | take | release   --from-data <the data service> [--from <the old console>] --to <this console> [--every 60] [--yes] [--as name] [--by name] [--why text]');
    return verb ? 2 : 0;
  } catch (e) {
    log(`failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

const proc: any = (globalThis as any).process;
if (proc?.argv?.[1] && /(?:^|[\\/])relay\.ts$/.test(String(proc.argv[1]))) {
  void main(proc.argv.slice(2), proc.env ?? {}, (line) => console.log(line)).then((code) => { proc.exitCode = code; });
}
