/**
 * Reading the old Build Studio into this one (build-studio-handover@1): the same plans, queue, history and archive,
 * none lost and none twice.
 *
 * The plugin reaches nothing but its own tables, so what the old Build Studio holds is handed to it as data, by the
 * command `driver.sync` (the hand-over relay, `relay.ts`, reads the old console's own read-only answers and sends
 * them). This file turns that reading into rows. Nothing is ever written back to the old console.
 *
 *   state      the old `state` answer (or its store document): every plan and build with its steps, status, queue
 *              place, history, PR, CI and fix PRs; the brake; the test lane's brake; the app list; the undo list (the
 *              store document has it, the `state` answer only its size); the fix library; its pipeline
 *   archive    archived rows in full, a page at a time; `archiveIds` (every id the old archive holds) ends a full
 *              reading
 *   testLog    test-lane runs in full
 *   piece      one piece of a reading too big for one message (below)
 *
 * The real store does not fit in one message: the relay keeps a message under 56 KB (`MESSAGE_MAX`, which fits the
 * console on either limit: 1 MB on `/api/shell/run` since Dec 30 2026, 64 KB before), one landed build is 1.7 MB and the
 * archive is 34 MB. So the live plans can be read in three ways, and any reading can come in pieces:
 *   - `state.items` alone: every plan there is (the old way; small stores)
 *   - `state.more: true`: only the plans it carries are put (added or replaced); nothing is removed, nothing else
 *     is touched. The carrier sends the plans that are missing or changed this way, a few at a time
 *   - `state.ids` (every plan the old one has, in its order) with `state.sums` (the mark of each, `itemSum`): a whole
 *     reading by name. A plan it does not carry must be here already, read from the old one, with the same mark, and
 *     not changed here since; if one is not, nothing is changed and the answer lists them (`want`). So the copy is whole or not at all, and a
 *     reading of a store that did not change is one small message
 *   - `piece: { id, n, of, text, sum }`: the text of a reading cut in pieces, sent in order. They are kept (the
 *     document part `inbox`) until the last one comes; then the text is checked against its mark and read as any
 *     reading. A piece out of turn is refused and the reading starts again from its first piece.
 *
 * None lost, none twice:
 *   - a plan is one row under its own id, here as there. A reading replaces the copy of every plan it names and
 *     removes the copies of plans the old one no longer has (removed or archived there). Reading the same thing
 *     twice changes nothing.
 *   - what was made here (never read from the old one: no `mirror` mark) is never touched by a reading.
 *   - an archived row keeps its id; a full reading removes the copies of rows the old archive no longer has (brought
 *     back or deleted there), so a plan is never in the live list and the archive at once.
 *   - the undo list and the fix library come with the plans: the undo list as the old one has it. An entry of the
 *     old fix library becomes an entry of the Fix Library here (`fixes.ts`), once: it is brought when it was never
 *     read, or changed there since, and from then on it is this console's own (changed or removed here, it is not
 *     brought again). Which were read, each with its mark, is the document part `fixesRead`.
 *
 * Every whole reading answers what is held here after it (`held`: how many plans and steps and the mark of all of
 * them in order, the undo list, the apps, the fix library), so the carrier can compare it with what it read.
 *
 * Pure: no I/O.
 */
import { drives, driverOf, DRIVER_PART, type SyncInfo } from './driver';
import { FIXES_PART } from './fixes';
import { APP_RE, IN_PIPELINE, Refused, normItem, normPause, now, type Doc, type Item, type Rec } from './model';
import { KNOBS, MIRROR_AS_FIELD, MIRROR_FIELD, MIRROR_SUM_FIELD, canon, knobValue, mark, sumOf, type Row } from './rows';

export const HANDOVER_SCHEMA = 'build-studio-handover@1';
/**
 * The kinds of reading this Build Studio takes, said with who drives (`driver` → `reads`). The carrier asks first: a
 * Build Studio that does not say `names` would read "every plan by name" as "there are no plans".
 */
export const READS = Object.freeze(['whole', 'more', 'names', 'pieces', 'undo', 'fix-library'] as const);
/** The mark on a row that was read from the old Build Studio. */
export const MIRROR = MIRROR_FIELD;
/** On a plan read from the old one: the mark of what was read (`itemSum`), so the same plan is not sent twice. */
export const MIRROR_SUM = MIRROR_SUM_FIELD;
/** On a plan read from the old one: the mark of the copy as it was kept here, so a copy changed here since (while this one drove) is read again. */
export const MIRROR_AS = MIRROR_AS_FIELD;
/** The most archived rows or test runs one reading may carry (the relay sends pages). */
export const PAGE_MAX = 200;
/** A reading in pieces: the most pieces, and the longest text of one (the relay's messages stay under 56 KB; the console takes 1 MB on `/api/shell/run`). */
export const PIECES_MAX = 5000;
export const PIECE_TEXT_MAX = 64 * 1024;
/** The document part that holds the pieces of a reading until its last one comes. */
export const INBOX_PART = 'inbox';
/** The document part that says which entries of the old fix library were read, each with its mark; the most a reading takes. */
export const FIXES_READ_PART = 'fixesRead';
export const FIX_LIBRARY_MAX = 500;

/** What the old console adds to a plan when it shows it. Never kept. */
const VIEW_FIELDS = ['label', 'tone', 'stage', 'next', 'editable', 'stepsDone', 'models', 'canAssign', 'wasSplit', 'canStop'];
const APP_FIELDS = ['id', 'name', 'description', 'source', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

export interface Piece { id: string; n: number; of: number; text: string; sum: string }

export interface Imported {
  /** the reading carries the live plans and builds (a page of archived rows or test runs does not) */
  live: boolean;
  items: Item[];
  /** only the plans it carries are put: nothing is removed (`state.more`) */
  more: boolean;
  /** every plan the old one has, in its order, when the reading names them (`state.ids`) */
  ids: string[] | null;
  /** the mark of each named plan as the old one has it (`state.sums`) */
  sums: Record<string, string>;
  /** the fix library's entries as the old one has them; null = the reading does not carry it */
  fixLibrary: Rec[] | null;
  /** one piece of a reading too big for one message */
  piece: Piece | null;
  /** the reading was put together from pieces under this id */
  pieced: string;
  control: Rec | null;
  testControl: Rec | null;
  apps: Rec[] | null;
  undo: Rec[] | null;
  /** the brake's numbers as the old one has them, by the name of the setting here */
  knobs: Record<string, number>;
  pipeline: SyncInfo['pipeline'];
  archive: Row[];
  archiveIds: string[] | null;
  testLog: Row[];
}
/** What is held here after a whole reading: counts, and marks of the content, for the carrier to compare. */
export interface Held { plans: number; steps: number; ids: string[]; sum: string; undo: { n: number; sum: string }; apps: string[]; fixLibrary: { n: number; sum: string } }
export interface MirrorCounts {
  plans: number; added: number; changed: number; same: number; removed: number; own: number; building: number; queued: number;
  /** plans a reading by name did not carry and this Build Studio does not have as the old one has them: nothing was changed */
  want?: string[];
  /** a piece was kept: which one, of how many */
  piece?: { id: string; n: number; of: number };
  held?: Held;
}

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const t = (v: unknown, cap: number): string => (typeof v === 'string' ? v : '').slice(0, cap);
const pause = (c: unknown): Rec | null => (isObj(c) ? normPause(c) : null);

function rowsOf(v: unknown, what: string): Row[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Refused(`${what} is a list of rows`, 'invalid');
  if (v.length > PAGE_MAX) throw new Refused(`${what}: at most ${PAGE_MAX} rows in one reading (send them a page at a time)`, 'invalid');
  const seen = new Set<string>();
  return v.map((r) => {
    if (!isObj(r) || typeof r.id !== 'string' || !r.id) throw new Refused(`${what}: every row has an id`, 'invalid');
    if (seen.has(r.id)) throw new Refused(`${what}: the id "${r.id}" is there twice`, 'invalid');
    seen.add(r.id);
    return r as Row;
  });
}

/** The brake's numbers out of the old control, each kept only when it is a whole number in its range here. */
function knobsOf(control: Rec | null): Record<string, number> {
  if (!control) return {};
  const num = (v: unknown, key: string): unknown => (isObj(v) ? v[key] : v);
  const loop: Rec = isObj(control.loopCheck) ? control.loopCheck : {};
  const found: Record<string, unknown> = {
    buildsAtOnce: control.cap, stepSlots: num(control.stepSlots, 'total'), queueLimit: num(control.queueLimit, 'limit'), stepMinutes: num(control.stepCap, 'minutes'),
    'loop.repeats': num(loop.repeats, 'value'), 'loop.errors': num(loop.errors, 'value'), 'loop.stallMinutes': num(loop.stallMinutes, 'value'),
  };
  const out: Record<string, number> = {};
  for (const k of KNOBS) { const n = knobValue(k, found[k.key]); if (n !== null) out[k.key] = n; }
  return out;
}

/** One plan as the old Build Studio holds it: what it shows about it, and the marks of a copy, dropped. */
function heldOf(raw: Rec): Rec {
  const it: Rec = { ...raw };
  for (const f of VIEW_FIELDS) delete it[f];
  delete it[MIRROR];
  delete it[MIRROR_SUM];
  delete it[MIRROR_AS];
  it.steps = (Array.isArray(raw.steps) ? raw.steps : []).filter(isObj).map((s) => { const { runsOn: _shown, ...step } = s; return step; });
  return it;
}

/** The mark of everything the old Build Studio holds of one plan: the same for the same plan, however it was read. */
export const itemSum = (raw: Rec): string => sumOf(heldOf(raw));

/** One plan of the old Build Studio as a row here: what it shows about it dropped, everything it holds kept. */
function itemOf(raw: Rec): Item {
  const it = heldOf(raw);
  const sum = sumOf(it);
  it[MIRROR] = true;
  it[MIRROR_SUM] = sum;
  const item = normItem(it);
  item[MIRROR_AS] = sumOf(item);
  return item;
}

function pieceOf(v: unknown): Piece {
  const p: Rec = isObj(v) ? v : {};
  const whole = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= PIECES_MAX;
  if (typeof p.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(p.id) || !whole(p.n) || !whole(p.of) || p.n > p.of || typeof p.text !== 'string' || !p.text || p.text.length > PIECE_TEXT_MAX || typeof p.sum !== 'string' || !p.sum) {
    throw new Refused(`a piece of a reading is { id, n, of, text, sum }: piece n of at most ${PIECES_MAX}, its text ${PIECE_TEXT_MAX} characters at most, sum the mark of the whole text`, 'invalid');
  }
  return { id: p.id, n: p.n, of: p.of, text: p.text, sum: p.sum };
}

function fixLibraryOf(v: unknown): Rec[] {
  if (!Array.isArray(v)) throw new Refused('fixLibrary is the list of the fix library\'s entries', 'invalid');
  if (v.length > FIX_LIBRARY_MAX) throw new Refused(`fixLibrary: at most ${FIX_LIBRARY_MAX} entries`, 'invalid');
  const seen = new Set<string>();
  return v.map((e) => {
    if (!isObj(e) || typeof e.id !== 'string' || !e.id) throw new Refused('fixLibrary: every entry has an id', 'invalid');
    if (seen.has(e.id)) throw new Refused(`fixLibrary: the id "${e.id}" is there twice`, 'invalid');
    seen.add(e.id);
    return { ...e };
  });
}

/** The id an entry of the old fix library has here: its own, marked, so it never meets an id made here. */
export const fixId = (oldId: string): string => `fx-${mark(oldId)}`;

/**
 * One entry of the old fix library as an entry of the Fix Library here. The old pipeline keeps a note per failure
 * (`{ title?, fails?, fix?, app?, text? }`, or only a text): the name is its title, else its first line, else its id.
 */
export function fixOf(e: Rec, at: string): Rec {
  const words = (v: unknown): string => (typeof v === 'string' ? v : '');
  const body = words(e.text) || words(e.body);
  const first = body.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? '';
  const stamp = words(e.addedAt) || words(e.at) || words(e.updatedAt) || at;
  return {
    id: fixId(String(e.id)), title: (words(e.title) || first || String(e.id)).slice(0, 200), fails: words(e.fails), fix: words(e.fix) || body, app: words(e.app),
    addedAt: stamp, addedBy: words(e.addedBy) || words(e.by) || 'the old fix library', updatedAt: words(e.updatedAt) || stamp, updatedBy: words(e.updatedBy) || words(e.by) || 'the old fix library',
  };
}

/** The mark of the whole old fix library as it was read: every entry's id with the mark of what it holds. */
export const fixLibrarySum = (entries: readonly Rec[]): string => mark(canon(entries.map((e) => [String(e.id), sumOf(e)]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))));

const EMPTY = (): Imported => ({ live: false, items: [], more: false, ids: null, sums: {}, fixLibrary: null, piece: null, pieced: '', control: null, testControl: null, apps: null, undo: null, knobs: {}, pipeline: { id: '', label: '', state: 'unknown' }, archive: [], archiveIds: null, testLog: [] });
const ZERO = (): MirrorCounts => ({ plans: 0, added: 0, changed: 0, same: 0, removed: 0, own: 0, building: 0, queued: 0 });

/** A reading of the old Build Studio, checked and cleaned. Refused when it is not one; nothing is guessed. */
export function read(snapshot: unknown): Imported {
  const snap: Rec = isObj(snapshot) ? snapshot : {};
  const state: Rec | null = isObj(snap.state) ? snap.state : null;
  if (snap.piece !== undefined && snap.piece !== null) {
    if (state || snap.archive !== undefined || snap.archiveIds !== undefined || snap.testLog !== undefined) throw new Refused('a piece of a reading comes alone: the reading itself is in the pieces', 'invalid');
    return { ...EMPTY(), piece: pieceOf(snap.piece) };
  }
  const out: Imported = { live: !!state, items: [], more: false, ids: null, sums: {}, fixLibrary: null, piece: null, pieced: '', control: null, testControl: null, apps: null, undo: null, knobs: {}, pipeline: { id: '', label: '', state: 'unknown' }, archive: rowsOf(snap.archive, 'archive'), archiveIds: null, testLog: rowsOf(snap.testLog, 'testLog') };
  if (snap.archiveIds !== undefined && snap.archiveIds !== null) {
    if (!Array.isArray(snap.archiveIds) || snap.archiveIds.some((x) => typeof x !== 'string' || !x)) throw new Refused('archiveIds is the id of every row the old archive holds', 'invalid');
    out.archiveIds = [...new Set(snap.archiveIds as string[])];
  }
  if (!state) {
    if (!out.archive.length && !out.testLog.length && !out.archiveIds) throw new Refused('a reading carries what the old Build Studio holds: { state: { items, control, pipeline }, archive?, archiveIds?, testLog? }', 'invalid');
    return out;
  }
  if (!Array.isArray(state.items)) throw new Refused('state.items is every plan and build of the old Build Studio', 'invalid');
  out.more = state.more === true;
  if (state.ids !== undefined && state.ids !== null) {
    if (out.more) throw new Refused('a reading either names every plan (state.ids) or only puts the ones it carries (state.more), not both', 'invalid');
    if (!Array.isArray(state.ids) || state.ids.some((x) => typeof x !== 'string' || !x) || new Set(state.ids).size !== state.ids.length) throw new Refused('state.ids is the id of every plan the old Build Studio has, in its order, each once', 'invalid');
    out.ids = [...(state.ids as string[])];
    if (isObj(state.sums)) for (const id of out.ids) if (typeof state.sums[id] === 'string' && state.sums[id]) out.sums[id] = state.sums[id];
  }
  const seen = new Set<string>();
  for (const raw of state.items) {
    if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) throw new Refused('state.items: every plan has an id', 'invalid');
    if (seen.has(raw.id)) throw new Refused(`state.items: the plan "${raw.id}" is there twice`, 'invalid');
    seen.add(raw.id);
    out.items.push(itemOf(raw));
  }
  if (out.ids) { const named = new Set(out.ids); const stray = out.items.find((it) => !named.has(it.id)); if (stray) throw new Refused(`state.items: the plan "${stray.id}" is not in state.ids`, 'invalid'); }
  const lib = state.fixLibrary ?? snap.fixLibrary;
  if (lib !== undefined && lib !== null) out.fixLibrary = fixLibraryOf(lib);
  out.control = pause(state.control);
  out.testControl = pause(state.testControl ?? (isObj(state.laneControl) ? state.laneControl.test : null));
  out.knobs = knobsOf(isObj(state.control) ? state.control : null);
  if (Array.isArray(state.apps)) out.apps = state.apps.filter((a): a is Rec => isObj(a) && typeof a.id === 'string' && APP_RE.test(a.id)).map((a) => Object.fromEntries(APP_FIELDS.filter((f) => f in a).map((f) => [f, a[f]])));
  if (Array.isArray(state.undo)) out.undo = state.undo.filter(isObj);
  const p: Rec = isObj(state.pipeline) ? state.pipeline : {};
  out.pipeline = { id: t(p.id, 60), label: t(p.label, 80), state: t(p.state, 30) || 'unknown' };
  return out;
}

/**
 * Keep one piece of a reading on the document. Returns the whole text when this was the last one (and forgets the
 * pieces), else null. A piece out of turn is refused; the same piece sent twice (its answer was lost) is taken once.
 */
function takePiece(doc: Doc, p: Piece): string | null {
  const box: Rec | null = isObj(doc[INBOX_PART]) ? doc[INBOX_PART] : null;
  const here = box && box.id === p.id && box.of === p.of ? box : null;
  let text: string;
  if (p.n === 1) text = p.text;
  else if (here && here.n === p.n && here.last === mark(p.text)) text = String(here.text); // sent twice: kept once
  else if (here && here.n === p.n - 1) text = String(here.text) + p.text;
  else throw new Refused(`Piece ${p.n} of ${p.of} of the reading "${p.id}" came out of turn (${here ? `${here.n} of them are here` : 'none of it is here'}). Send it again from piece 1.`, 'conflict');
  if (p.n < p.of) { doc[INBOX_PART] = { id: p.id, of: p.of, n: p.n, last: mark(p.text), text }; return null; }
  delete doc[INBOX_PART];
  if (mark(text) !== p.sum) throw new Refused(`The pieces of the reading "${p.id}" do not make the text that was sent (its mark differs). Send it again from piece 1.`, 'invalid');
  return text;
}

/** What is held here now, counted and marked, for the carrier to compare with what it read. */
export function held(doc: Doc): Held {
  const mirrored = doc.items.filter((it) => it[MIRROR]);
  const undo: Rec[] = Array.isArray(doc.undo) ? doc.undo : [];
  const lib: Rec = isObj(doc[FIXES_READ_PART]) ? doc[FIXES_READ_PART] : {};
  return {
    plans: mirrored.length, steps: mirrored.reduce((n, it) => n + (Array.isArray(it.steps) ? it.steps.length : 0), 0),
    ids: mirrored.map((it) => it.id), sum: mark(mirrored.map((it) => `${it.id}=${String(it[MIRROR_SUM] ?? '')}`).join('\n')),
    undo: { n: undo.length, sum: mark(canon(undo)) },
    apps: (Array.isArray(doc.apps) ? doc.apps : []).filter(isObj).map((a: Rec) => String(a.id)),
    fixLibrary: { n: Object.keys(lib).length, sum: mark(canon(Object.keys(lib).sort().map((id) => [id, String(lib[id])]))) },
  };
}

/**
 * Put a reading's live part on the document: the copy of every plan it names, in its order, then what was made
 * here. Refused while this Build Studio drives (its own rows are the truth then). Returns what changed.
 *
 * A piece is kept and nothing else happens until the last one; then `imp` becomes the reading the pieces made (the
 * caller writes its archived rows and test runs with the same write).
 */
export function mirror(doc: Doc, imp: Imported, o: { by?: string; at?: string } = {}): MirrorCounts {
  if (drives(doc)) throw new Refused('This Build Studio drives the builds now, so nothing is read over them from the old one. Hand the driver back first.', 'conflict');
  if (imp.piece) {
    const p = imp.piece;
    const text = takePiece(doc, p);
    if (text === null) return { ...ZERO(), piece: { id: p.id, n: p.n, of: p.of } };
    let whole: unknown;
    try { whole = JSON.parse(text); } catch { throw new Refused(`The reading "${p.id}" is not a reading once its pieces are put together.`, 'invalid'); }
    const made = read(whole);
    if (made.piece) throw new Refused('A reading in pieces does not hold pieces itself.', 'invalid');
    Object.assign(imp, made, { pieced: p.id });
  }
  // the same reading again after a write that did not go through: its pieces are still here, and are not needed
  if (imp.pieced && isObj(doc[INBOX_PART]) && (doc[INBOX_PART] as Rec).id === imp.pieced) delete doc[INBOX_PART];
  if (!imp.live) return ZERO(); // a page of archived rows or test runs: the plans stay as they are
  const at = o.at || now();
  const was = new Map(doc.items.map((it) => [it.id, JSON.stringify(it)]));
  const given = new Map(imp.items.map((it) => [it.id, it]));

  if (imp.more) {
    // only the plans it carries: each in its place when it is here already, else after the others read from the old one
    const counts: MirrorCounts = { ...ZERO(), plans: imp.items.length, own: doc.items.filter((it) => !it[MIRROR]).length };
    for (const it of imp.items) { const before = was.get(it.id); if (before === undefined) counts.added++; else if (before === JSON.stringify(it)) counts.same++; else counts.changed++; }
    const kept = doc.items.map((it) => given.get(it.id) ?? it);
    const fresh = imp.items.filter((it) => !was.has(it.id));
    const firstOwn = kept.findIndex((it) => !it[MIRROR]);
    doc.items = firstOwn < 0 ? [...kept, ...fresh] : [...kept.slice(0, firstOwn), ...fresh, ...kept.slice(firstOwn)];
    return counts;
  }

  let items = imp.items;
  if (imp.ids) {
    const here = new Map(doc.items.filter((it) => it[MIRROR]).map((it) => [it.id, it]));
    const asRead = (it: Item, id: string) => (imp.sums[id] === undefined || it[MIRROR_SUM] === imp.sums[id]) && it[MIRROR_AS] === sumOf(it);
    const want = imp.ids.filter((id) => !given.has(id) && !(here.has(id) && asRead(here.get(id)!, id)));
    if (want.length) return { ...ZERO(), plans: imp.ids.length, own: doc.items.filter((it) => !it[MIRROR]).length, want };
    items = imp.ids.map((id) => given.get(id) ?? here.get(id)!);
  }
  const named = new Set(items.map((it) => it.id));
  const own = doc.items.filter((it) => !it[MIRROR] && !named.has(it.id));
  const counts: MirrorCounts = { plans: items.length, added: 0, changed: 0, same: 0, removed: doc.items.filter((it) => it[MIRROR] && !named.has(it.id)).length, own: own.length, building: 0, queued: 0 };
  for (const it of items) {
    const before = was.get(it.id);
    if (before === undefined) counts.added++; else if (before === JSON.stringify(it)) counts.same++; else counts.changed++;
    if (IN_PIPELINE.has(it.status)) counts.building++;
    if (it.status === 'queued') counts.queued++;
  }
  doc.items = [...items, ...own];
  if (imp.control) doc.control = { ...(isObj(doc.control) ? doc.control : {}), ...imp.control };
  if (imp.testControl) doc.laneControl = { test: imp.testControl };
  if (imp.undo) doc.undo = imp.undo;
  if (imp.apps) {
    const ids = new Set(imp.apps.map((a) => a.id));
    doc.apps = [...imp.apps, ...(Array.isArray(doc.apps) ? doc.apps : []).filter((a: Rec) => isObj(a) && !ids.has(a.id))];
  }
  if (imp.fixLibrary) {
    // an entry is brought once: when it was never read, or holds something else there now. After that it is this console's own
    const was: Rec = isObj(doc[FIXES_READ_PART]) ? doc[FIXES_READ_PART] : {};
    const readNow: Rec = {};
    const fresh: Rec[] = [];
    for (const e of imp.fixLibrary) { const sum = sumOf(e); readNow[String(e.id)] = sum; if (was[String(e.id)] !== sum) fresh.push(fixOf(e, at)); }
    if (fresh.length) {
      const ids = new Set(fresh.map((f) => f.id));
      doc[FIXES_PART] = [...fresh, ...(Array.isArray(doc[FIXES_PART]) ? (doc[FIXES_PART] as Rec[]) : []).filter((f) => isObj(f) && !ids.has(f.id))];
    }
    if (Object.keys(readNow).length) doc[FIXES_READ_PART] = readNow; else delete doc[FIXES_READ_PART];
  }
  const sync: SyncInfo = { at, by: t(o.by, 120), plans: counts.plans, building: counts.building, queued: counts.queued, pipeline: imp.pipeline };
  doc[DRIVER_PART] = { ...driverOf(doc), sync };
  counts.held = held(doc);
  return counts;
}

/** The archived rows of a reading as they are kept here: marked as read from the old one. */
export const archiveRows = (imp: Imported): Row[] => imp.archive.map((r) => ({ ...r, [MIRROR]: true }));

/** The copies to remove after a full reading of the old archive: read from it once, no longer in it. */
export function archiveGone(imp: Imported, have: readonly Row[]): string[] {
  if (!imp.archiveIds) return [];
  const keep = new Set([...imp.archiveIds, ...imp.archive.map((r) => String(r.id))]);
  return have.filter((r) => r[MIRROR] === true && !keep.has(String(r.id))).map((r) => String(r.id));
}

/**
 * What this Build Studio holds, for the hand-back: every plan and build as the old one keeps them, and which of them
 * were made or moved here since the driver was taken (`since`), so they can be told to the old one.
 */
export function exportDoc(doc: Doc, since = ''): Rec {
  const items = doc.items.map((it) => { const { [MIRROR]: _mark, [MIRROR_SUM]: _sum, [MIRROR_AS]: _as, ...rest } = it; return rest; });
  const changed = doc.items.filter((it) => !it[MIRROR] || (since && String(it.updatedAt ?? '') > since) || (since && String(it.statusAt ?? '') > since))
    .map((it) => ({ id: it.id, title: it.title, status: it.status, change: it[MIRROR] ? 'changed' : 'added', updatedAt: it.updatedAt }));
  return { $axf: HANDOVER_SCHEMA, at: now(), since, state: { items, control: normPause(doc.control), laneControl: { test: normPause(isObj(doc.laneControl) ? doc.laneControl.test : null) }, apps: Array.isArray(doc.apps) ? doc.apps : [] }, changed };
}
