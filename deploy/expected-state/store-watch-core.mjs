/**
 * expected-state-store-watch@1: the decisions of the store watch (the expected-state store check, every minute).
 * Pure: no IO, no clock of its own. The IO side is store-watch.mjs.
 *
 * The expected-state document names the one active builds store and how many builds it should hold
 * (expected-state-core.mjs storeCheck). The watchdog compares the count every 20 minutes and flags a jump. The store
 * watch runs the same check every minute, row by row: a build row that appeared since the last pass and that nobody
 * asked for is quarantined, the writer that added it is named from the builds journal and stopped, and Brett is told
 * once.
 *
 * A row nobody asked for:
 *   - it has no Plan Studio build ID: the intake gate's ID check (framework/core/build-id.mjs gateBuildId) refuses it
 *     (`missing-id`, `bad-format`, `not-from-plan-studio`: no provenance record made on the VPS), or
 *   - it is not in the expected state (`not-in-expected-state`): it takes the store past the count the document allows
 *     (expectedBuilds + tolerance, storeCheck). The newest rows over the line are the ones quarantined. A row whose ID
 *     a person asked for in Plan Studio (record origin `plan-studio` or `approved`) is never quarantined for the count:
 *     the watchdog's `store-jump` flag still says the count is off.
 *
 * Never judged: rows that were already there on the first pass (the baseline), deleted and already rejected rows, the
 * live demo's throwaway builds (demo-build@1) and the Pipeline Autofixer's own builds (watchdog-core.mjs isAutofixer).
 * A writer that is the Pipeline Autofixer is never stopped.
 *
 * One event per thing found (expected-state-store-event@1), kept as a row on the data store (data-store@1):
 *   { $axf, id, at, kind: 'rogue-row' | 'store-unreadable' | 'store-mismatch', dryRun,
 *     row: { id, title, status, createdAt } | null, reason, detail,
 *     writer: { found, by, action, rev, at, launcher: { kind, name, key, via }, protected } | null,
 *     quarantine: { ok, from, error } | null,
 *     stop: { ok, how, targets: [..], block, protected, error } | null,
 *     alert: { sent, key, why } | null }
 */
import * as B from '../../framework/core/build-id.mjs';
import { isDemo } from '../../framework/core/demo-build.mjs';
import * as C from './expected-state-core.mjs';
import * as RC from './cause-core.mjs';
import * as W from './watchdog-core.mjs';

export const SCHEMA = 'expected-state-store-watch@1';
export const EVENT_FRAME = 'expected-state-store-event@1';
export const STATE_FRAME = 'expected-state-store-watch-state@1';
export const BY = 'expected-state-store-watch';
export const EVENT_KINDS = Object.freeze(['rogue-row', 'store-unreadable', 'store-mismatch']);
/** Why a row is rogue: the gate's three ID reasons, plus the count the expected state allows. */
export const NOT_EXPECTED = 'not-in-expected-state';
export const ID_REASONS = Object.freeze(['missing-id', 'bad-format', 'not-from-plan-studio']);
export const REASONS = Object.freeze({ ...Object.fromEntries(ID_REASONS.map((r) => [r, B.REJECT_REASONS[r]])), [NOT_EXPECTED]: 'It is not in the expected state.' });
/** Record origins a person asked for (framework/core/build-id.mjs ORIGINS): never quarantined for the count. */
export const ASKED_ORIGINS = Object.freeze(['plan-studio', 'approved']);
/** Where the rows live on the data store (data-store@1 keys in the `builds` namespace; they have no file anywhere). */
export const KEYS = Object.freeze({ ns: 'builds', prefix: 'store-watch/events/', state: 'builds/store-watch/state.json', event: (id) => `builds/store-watch/events/${id}.json` });
/** The alert key: under the watchdog's own notify type (keyPrefix expected-state:watchdog:, pushed to the phone). */
export const ALERT_PREFIX = 'expected-state:watchdog:store-watch:';
export const KNOWN_MAX = 20000;
export const EVENTS_MAX = 500;

const str = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const slug = (s, max = 40) => str(s, 200).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');

/** What the watch needs of a build row. */
export const rowOf = (b) => { const o = obj(b); return { id: str(o.id, 200), title: str(o.title, 200), status: str(o.status, 40), deleted: o.deleted === true, demo: isDemo(o), createdAt: str(o.createdAt || o.addedAt || o.at, 40) }; };

/** The watch's own row between passes. `known` null = no pass yet: the next one is the baseline and judges nothing. */
export function normWatch(doc) {
  const o = obj(doc);
  const flag = (v) => (obj(v).since ? { since: str(v.since, 40), error: str(v.error, 300), alertedAt: str(v.alertedAt, 40), event: str(v.event, 80) } : null);
  return { $axf: STATE_FRAME, at: str(o.at, 40), baselineAt: str(o.baselineAt, 40), passes: Number(o.passes) || 0,
    known: Array.isArray(o.known) ? [...new Set(o.known.map((x) => str(x, 200)).filter(Boolean))].slice(0, KNOWN_MAX) : null,
    count: Number.isFinite(Number(o.count)) ? Number(o.count) : null, unreadable: flag(o.unreadable), mismatch: flag(o.mismatch), last: obj(o.last) };
}

/** Is this row, or this writer, the Pipeline Autofixer's (never quarantined, never stopped)? */
export const protectedRow = (row) => W.isAutofixer('build', row?.id) || W.NEVER_TOUCH.test(str(row?.title, 200));
export const protectedWriter = (by) => { const n = str(by, 200); return W.NEVER_TOUCH.test(n) || W.isAutofixer('build', n) || W.isAutofixer('session', n); };

/** Rows that appeared since the last pass and may be judged. `known` null (the baseline pass) → none. */
export function freshRows(rows, known) {
  if (!Array.isArray(known)) return [];
  const had = new Set(known);
  return (Array.isArray(rows) ? rows : []).map(rowOf).filter((r) => !had.has(r.id) && !r.deleted && r.status !== B.REJECTED_STATUS && !r.demo && !protectedRow(r));
}

/**
 * Is the store that was read the one the expected-state document names? `seen` = { key, mode, scratch }.
 * A scratch store (a test's own file) is never compared. → { ok, why }
 */
export function activeCheck(storeRef, seen) {
  const want = C.normStoreRef(storeRef); const s = obj(seen);
  if (s.scratch) return { ok: true, why: '' };
  if (str(s.key) && str(s.key) !== want.key) return { ok: false, why: `the builds store in use is ${str(s.key)}; the expected state names ${want.where}:${want.key}` };
  if (str(s.mode) && str(s.mode) !== want.mode) return { ok: false, why: `the builds store is in ${str(s.mode)} mode; the expected state names ${want.where}:${want.key} in ${want.mode} mode` };
  return { ok: true, why: '' };
}

/**
 * One pass over the rows → { baseline, fresh, rogue: [{ row, reason, detail }], known, store }.
 *   rows      every build row of the store            known     the ids of the last pass (null = baseline)
 *   records   Map / object: id → its provenance record (only the fresh rows are looked up)
 *   migrated  the store carries the one-build-ID stamp (before it no ID is judged, as the intake gate does)
 */
export function decide({ state, rows, known, records = {}, migrated = true } = {}) {
  const all = (Array.isArray(rows) ? rows : []).map(rowOf).filter((r) => r.id || !r.deleted);
  const ids = [...new Set(all.map((r) => r.id).filter(Boolean))];
  const live = all.filter((r) => !r.deleted);
  const store = C.storeCheck(state, live.length);
  if (!Array.isArray(known)) return { baseline: true, fresh: [], rogue: [], known: ids, store };
  const rec = (id) => (records instanceof Map ? records.get(id) : obj(records)[id]) ?? null;
  const fresh = freshRows(all, known);
  const rogue = [];
  const taken = new Set();
  if (migrated) {
    for (const r of fresh) {
      const g = B.gateBuildId(r.id, { record: rec(r.id), build: null });
      if (g.ok || !ID_REASONS.includes(g.reason)) continue;
      taken.add(r); rogue.push({ row: r, reason: g.reason, detail: g.detail });
    }
  }
  // the count: the rows over the line the document allows, newest first; a row a person asked for is never one of them
  const over = store.expected > 0 ? store.actual - (store.expected + store.tolerance) : 0;
  if (over > 0) {
    const rest = fresh.filter((r) => !taken.has(r) && !ASKED_ORIGINS.includes(rec(r.id)?.origin)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const r of rest.slice(0, Math.max(0, over - taken.size))) {
      rogue.push({ row: r, reason: NOT_EXPECTED, detail: `The store holds ${store.actual} builds; the expected state allows ${store.expected} (±${store.tolerance}).` });
    }
  }
  return { baseline: false, fresh, rogue, known: ids, store };
}

/** Who added a row, from its journal entry ({ rev, at, by, action } or null) → the writer record. */
export function writerOf(entry) {
  const e = obj(entry); const by = str(e.by, 160);
  if (!by) return { found: false, by: '', action: '', rev: 0, at: '', launcher: RC.attribute({}), protected: false };
  return { found: true, by, action: str(e.action, 80), rev: Number(e.rev) || 0, at: str(e.at, 40), launcher: RC.attribute({ by }), protected: protectedWriter(by) };
}
/** The writer's name as people read it: who, and through what. */
export const writerLine = (w) => (w?.found ? `${w.by}${w.action ? ` (${w.action}${w.rev ? `, journal rev ${w.rev}` : ''})` : ''}` : 'an unknown writer (no journal entry names who added it)');

/**
 * What can be stopped for a writer. `sessions` = live tmux session names, `units` = systemd unit names that exist,
 * `self` = the session this pass runs in. → { sessions: [name], units: [unit] }. The Pipeline Autofixer, expected
 * infrastructure and the expected-state units themselves are never in the answer.
 */
export function stopTargets(writer, { sessions = [], units = [], self = '' } = {}) {
  const w = obj(writer);
  if (!w.found || w.protected) return { sessions: [], units: [] };
  const by = w.by; const l = obj(w.launcher);
  const names = new Set([by, l.name].filter(Boolean));
  const mine = (n) => names.has(n) || [...names].some((x) => n.startsWith(`${W.SESSION_PREFIX}${x}--`) || `${W.SESSION_PREFIX}${x}` === n);
  const ss = sessions.map((n) => str(n, 200)).filter((n) => n && n !== self && n.startsWith(W.SESSION_PREFIX) && mine(n) && !W.isAutofixer('session', n) && !W.isExpectedSession(n));
  const base = new Set([...names].flatMap((x) => { const u = x.replace(/\.(service|timer)$/, ''); return /^[A-Za-z0-9][\w.@-]{0,80}$/.test(u) ? [u, u.startsWith('axf-') ? u : `axf-${u}`] : []; }));
  if (l.kind === 'lander') base.add('axf-lander');
  const us = units.map((u) => str(u, 120)).filter((u) => base.has(u.replace(/\.(service|timer)$/, '')) && !W.NEVER_TOUCH.test(u) && !/^axf-expected-state-/.test(u));
  return { sessions: [...new Set(ss)], units: [...new Set(us)] };
}

/** A short stable id for an event: the same thing found again is the same row. */
export function eventId(kind, key) {
  const k = str(key, 400);
  return `${kind === 'rogue-row' ? 'row' : kind === 'store-unreadable' ? 'unreadable' : 'mismatch'}-${slug(k, 40) || 'x'}-${RC.hash(`${kind}|${k}`)}`;
}

export function normEvent(e) {
  const o = obj(e);
  if (!EVENT_KINDS.includes(o.kind) || !str(o.id)) return null;
  return { ...o, $axf: EVENT_FRAME, id: str(o.id, 80), at: str(o.at, 40), kind: o.kind, dryRun: o.dryRun === true, row: o.row ? { id: str(o.row.id, 200), title: str(o.row.title, 200), status: str(o.row.status, 40), createdAt: str(o.row.createdAt, 40) } : null,
    reason: str(o.reason, 60), detail: str(o.detail, 600), writer: o.writer ?? null, quarantine: o.quarantine ?? null, stop: o.stop ?? null, alert: o.alert ?? null };
}

/** One plain line per event (the CLI and the alert use the same words). */
export function line(e) {
  const x = obj(e);
  if (x.kind === 'store-unreadable') return `could not read the builds store: ${x.detail}. Nothing was quarantined or stopped.`;
  if (x.kind === 'store-mismatch') return `${x.detail}. Nothing was judged.`;
  const q = x.dryRun ? 'would be quarantined (dry run)' : x.quarantine?.ok ? `quarantined (Rejected, was ${x.quarantine.from || 'unknown'})` : `NOT quarantined: ${x.quarantine?.error || 'no answer'}`;
  const st = obj(x.stop);
  const stopped = x.dryRun ? 'writer not stopped (dry run)' : st.protected ? 'writer is the Pipeline Autofixer: never stopped' : st.ok ? `stopped ${st.targets.join(', ')}` : `writer not stopped: ${st.error || 'nothing running carries its name'}${st.block ? ` (blocked: ${st.block})` : ''}`;
  return `row ${x.row?.id || '(no id)'}: ${REASONS[x.reason] ?? x.reason} ${x.detail && x.detail !== REASONS[x.reason] ? `${x.detail} ` : ''}Added by ${writerLine(x.writer)}. ${q}; ${stopped}.`.replace(/\s+/g, ' ');
}

/** The one alert for an event (the alert hub's shape, as the watchdog's FYI). Flat meta: the console refuses nested. */
export function alertOf(e) {
  const x = normEvent(e); if (!x) return null;
  const rogue = x.kind === 'rogue-row';
  const title = rogue ? `Builds store: row "${x.row?.id || '(no id)'}" nobody asked for, added by ${x.writer?.found ? x.writer.by : 'an unknown writer'}${x.dryRun ? ' (dry run)' : ''}`
    : x.kind === 'store-unreadable' ? 'Store watch could not read the builds store: nothing was stopped' : 'Store watch: the builds store in use is not the one the expected state names';
  const undo = rogue && !x.dryRun ? [x.quarantine?.ok ? 'Put the row back: un-reject it on the Pipeline screen (Rejected).' : '', ...(obj(x.stop).undo ?? [])].filter(Boolean) : [];
  return {
    source: 'pipeline', key: `${ALERT_PREFIX}${x.id}`, severity: rogue ? 'warning' : 'error', link: 'view:expected-state',
    title: title.slice(0, 200), body: [line(x), ...undo, 'Events: node deploy/expected-state/expected-state.mjs watch'].join('\n').slice(0, 1500),
    meta: { kind: 'expected-state.store-watch', event: x.id, what: x.kind, row: String(x.row?.id ?? ''), reason: x.reason, writer: String(x.writer?.by ?? ''), launcher: String(x.writer?.launcher?.key ?? ''), dryRun: x.dryRun },
  };
}
