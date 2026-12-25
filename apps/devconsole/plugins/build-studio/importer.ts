/**
 * Reading the old Build Studio into this one (build-studio-handover@1): the same plans, queue, history and archive,
 * none lost and none twice.
 *
 * The plugin reaches nothing but its own tables, so what the old Build Studio holds is handed to it as data, by the
 * command `driver.sync` (the hand-over relay, `relay.ts`, reads the old console's own read-only answers and sends
 * them). This file turns that reading into rows. Nothing is ever written back to the old console.
 *
 *   state      the old `state` answer (or its store document): every plan and build with its steps, status, queue
 *              place, history, PR, CI and fix PRs; the brake; the test lane's brake; the app list; its pipeline
 *   archive    archived rows in full, a page at a time; `archiveIds` (every id the old archive holds) ends a full
 *              reading
 *   testLog    test-lane runs in full
 *
 * None lost, none twice:
 *   - a plan is one row under its own id, here as there. A reading replaces the copy of every plan it names and
 *     removes the copies of plans the old one no longer has (removed or archived there). Reading the same thing
 *     twice changes nothing.
 *   - what was made here (never read from the old one: no `mirror` mark) is never touched by a reading.
 *   - an archived row keeps its id; a full reading removes the copies of rows the old archive no longer has (brought
 *     back or deleted there), so a plan is never in the live list and the archive at once.
 *
 * Pure: no I/O.
 */
import { drives, driverOf, DRIVER_PART, type SyncInfo } from './driver';
import { APP_RE, IN_PIPELINE, Refused, normItem, normPause, now, type Doc, type Item, type Rec } from './model';
import { KNOBS, knobValue, type Row } from './rows';

export const HANDOVER_SCHEMA = 'build-studio-handover@1';
/** The mark on a row that was read from the old Build Studio. */
export const MIRROR = 'mirror';
/** The most archived rows or test runs one reading may carry (the relay sends pages). */
export const PAGE_MAX = 200;

/** What the old console adds to a plan when it shows it. Never kept. */
const VIEW_FIELDS = ['label', 'tone', 'stage', 'next', 'editable', 'stepsDone', 'models', 'canAssign', 'wasSplit', 'canStop'];
const APP_FIELDS = ['id', 'name', 'description', 'source', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

export interface Imported {
  /** the reading carries the live plans and builds (a page of archived rows or test runs does not) */
  live: boolean;
  items: Item[];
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
export interface MirrorCounts { plans: number; added: number; changed: number; same: number; removed: number; own: number; building: number; queued: number }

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

/** One plan of the old Build Studio as a row here: what it shows about it dropped, everything it holds kept. */
function itemOf(raw: Rec): Item {
  const it: Rec = { ...raw };
  for (const f of VIEW_FIELDS) delete it[f];
  it.steps = (Array.isArray(raw.steps) ? raw.steps : []).filter(isObj).map((s) => { const { runsOn: _shown, ...step } = s; return step; });
  it[MIRROR] = true;
  return normItem(it);
}

/** A reading of the old Build Studio, checked and cleaned. Refused when it is not one; nothing is guessed. */
export function read(snapshot: unknown): Imported {
  const snap: Rec = isObj(snapshot) ? snapshot : {};
  const state: Rec | null = isObj(snap.state) ? snap.state : null;
  const out: Imported = { live: !!state, items: [], control: null, testControl: null, apps: null, undo: null, knobs: {}, pipeline: { id: '', label: '', state: 'unknown' }, archive: rowsOf(snap.archive, 'archive'), archiveIds: null, testLog: rowsOf(snap.testLog, 'testLog') };
  if (snap.archiveIds !== undefined && snap.archiveIds !== null) {
    if (!Array.isArray(snap.archiveIds) || snap.archiveIds.some((x) => typeof x !== 'string' || !x)) throw new Refused('archiveIds is the id of every row the old archive holds', 'invalid');
    out.archiveIds = [...new Set(snap.archiveIds as string[])];
  }
  if (!state) {
    if (!out.archive.length && !out.testLog.length && !out.archiveIds) throw new Refused('a reading carries what the old Build Studio holds: { state: { items, control, pipeline }, archive?, archiveIds?, testLog? }', 'invalid');
    return out;
  }
  if (!Array.isArray(state.items)) throw new Refused('state.items is every plan and build of the old Build Studio', 'invalid');
  const seen = new Set<string>();
  for (const raw of state.items) {
    if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) throw new Refused('state.items: every plan has an id', 'invalid');
    if (seen.has(raw.id)) throw new Refused(`state.items: the plan "${raw.id}" is there twice`, 'invalid');
    seen.add(raw.id);
    out.items.push(itemOf(raw));
  }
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
 * Put a reading's live part on the document: the copy of every plan it names, in its order, then what was made
 * here. Refused while this Build Studio drives (its own rows are the truth then). Returns what changed.
 */
export function mirror(doc: Doc, imp: Imported, o: { by?: string; at?: string } = {}): MirrorCounts {
  if (drives(doc)) throw new Refused('This Build Studio drives the builds now, so nothing is read over them from the old one. Hand the driver back first.', 'conflict');
  if (!imp.live) return { plans: 0, added: 0, changed: 0, same: 0, removed: 0, own: 0, building: 0, queued: 0 }; // a page of archived rows or test runs: the plans stay as they are
  const at = o.at || now();
  const was = new Map(doc.items.map((it) => [it.id, JSON.stringify(it)]));
  const named = new Set(imp.items.map((it) => it.id));
  const own = doc.items.filter((it) => !it[MIRROR] && !named.has(it.id));
  const counts: MirrorCounts = { plans: imp.items.length, added: 0, changed: 0, same: 0, removed: doc.items.filter((it) => it[MIRROR] && !named.has(it.id)).length, own: own.length, building: 0, queued: 0 };
  for (const it of imp.items) {
    const before = was.get(it.id);
    if (before === undefined) counts.added++; else if (before === JSON.stringify(it)) counts.same++; else counts.changed++;
    if (IN_PIPELINE.has(it.status)) counts.building++;
    if (it.status === 'queued') counts.queued++;
  }
  doc.items = [...imp.items, ...own];
  if (imp.control) doc.control = { ...(isObj(doc.control) ? doc.control : {}), ...imp.control };
  if (imp.testControl) doc.laneControl = { test: imp.testControl };
  if (imp.undo) doc.undo = imp.undo;
  if (imp.apps) {
    const ids = new Set(imp.apps.map((a) => a.id));
    doc.apps = [...imp.apps, ...(Array.isArray(doc.apps) ? doc.apps : []).filter((a: Rec) => isObj(a) && !ids.has(a.id))];
  }
  const sync: SyncInfo = { at, by: t(o.by, 120), plans: counts.plans, building: counts.building, queued: counts.queued, pipeline: imp.pipeline };
  doc[DRIVER_PART] = { ...driverOf(doc), sync };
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
  const items = doc.items.map((it) => { const { [MIRROR]: _mark, ...rest } = it; return rest; });
  const changed = doc.items.filter((it) => !it[MIRROR] || (since && String(it.updatedAt ?? '') > since) || (since && String(it.statusAt ?? '') > since))
    .map((it) => ({ id: it.id, title: it.title, status: it.status, change: it[MIRROR] ? 'changed' : 'added', updatedAt: it.updatedAt }));
  return { $axf: HANDOVER_SCHEMA, at: now(), since, state: { items, control: normPause(doc.control), laneControl: { test: normPause(isObj(doc.laneControl) ? doc.laneControl.test : null) }, apps: Array.isArray(doc.apps) ? doc.apps : [] }, changed };
}
