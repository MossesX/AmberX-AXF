/**
 * The store watch: the expected-state store check, every minute, against the active builds store
 * (expected-state-store-watch@1; decisions in store-watch-core.mjs). Run through expected-state.mjs:
 *
 *   node deploy/expected-state/expected-state.mjs watch [--limit n] [--json]     the events, newest first, and the last pass
 *   node deploy/expected-state/expected-state.mjs watch run [--dry-run] [--json] one pass (axf-expected-state-store-watch.timer)
 *
 * One pass: read the watch's own row, read every build row of the store, and judge the rows that appeared since the
 * last pass. A row nobody asked for (no Plan Studio build ID, or past the count the expected state allows) is
 *   1. quarantined: parked as Rejected, the intake gate's own park (framework/cli/build-gate.mjs rejectBuild), so it
 *      shows on the Rejected list and only a person puts it back;
 *   2. traced: the journal entry that added it names the writer (`by`, `action`, the revision);
 *   3. stopped: the writer's live tmux sessions are killed and its systemd units stopped, and the launcher is blocked
 *      from starting that build (the watchdog's blocks, cause-core.mjs). The Pipeline Autofixer is never stopped and
 *      its builds are never quarantined;
 *   4. told once: one alert through the console's alert hub (the watchdog's sendFyi, with its outbox), naming the
 *      writer and the row;
 *   5. recorded: one expected-state-store-event@1 row on the data store.
 * A store, a records folder or a watch row that cannot be read: nothing is quarantined, nothing is stopped, and one
 * alert says so (again only after it was readable in between). The first pass is the baseline and judges nothing.
 * The watchdog's settings apply: `enabled` off = no pass, `dryRun` on = decide, record and tell, change nothing.
 *
 * Rows (data-store@1 keys, reached with framework/core/data-files.mjs callSync; no file is written here):
 *   builds/store-watch/state.json            the watch's own row: the ids of the last pass, what is unreadable since when
 *   builds/store-watch/events/<id>.json      one row per event
 * Test seams: `io` on pass() and events() replaces every outside call; from the command line AXF_DATA_CALL_SYNC names
 * another data-call helper, AXF_BUILDS_STORE a scratch store, AXF_EXPECTED_STATE_ACT_LOG records kills and unit stops
 * instead of doing them, AXF_WATCHDOG_NOTIFY_LOG records the alert, AXF_SYSTEMD_DIR / AXF_SYSTEMCTL as the watchdog.
 */
import { appendFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as RC from './cause-core.mjs';
import * as SW from './store-watch-core.mjs';
import * as S from './expected-state.mjs';
import * as WD from './watchdog.mjs';

const mod = (rel) => import(pathToFileURL(join(S.ROOT, rel)).href);
const msg = (e) => String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);
const nowIso = (env) => (Date.parse(env.AXF_EXPECTED_STATE_NOW || '') ? new Date(env.AXF_EXPECTED_STATE_NOW).toISOString() : new Date().toISOString());
/** How far back from the journal's end the entry that added a row is looked for (it was added within the last minute). */
export const JOURNAL_TAIL = 600;
const MARK_FILE = 'store-watch-away.json';
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** A row of the data store: its data, or null when there is none. Throws when the store cannot be reached. */
function getRow(call, key) {
  try { const r = call({ op: 'get', key }); return r ? { data: r.data, etag: r.etag } : null; } catch (e) { if (e?.code === 'not_found') return null; throw e; }
}
function putRow(call, key, data) {
  for (let i = 0; ; i += 1) {
    const cur = getRow(call, key);
    try { return call({ op: 'put', key, data, ...(cur ? { ifMatch: cur.etag } : { create: true }) }); } catch (e) { if (!['conflict', 'exists'].includes(e?.code) || i >= 3) throw e; }
  }
}

/** The entry that added build `id`, from the end of the journal on axf-data (this month's key, then last month's). */
export function remoteAddEntry(call, id, { at, page = 100, tail = JOURNAL_TAIL } = {}) {
  const month = (d) => d.toISOString().slice(0, 7);
  const now = new Date(at); const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  let left = tail;
  for (const m of [month(now), month(prev)]) {
    const path = `journal/${m}`;
    const items = (call({ op: 'list', ns: 'builds', prefix: path })?.items ?? []).filter((i) => i.path === path && !i.deleted);
    const count = Math.max(0, ...items.map((i) => Number(String(i.etag ?? '').split('-')[0]) || 0));
    for (let end = count; end > 0 && left > 0; end -= page) {
      const since = Math.max(0, end - page);
      let r; try { r = call({ op: 'read', key: `builds/${path}`, since, limit: end - since }); } catch (e) { if (e?.code === 'not_found') break; throw e; }
      left -= end - since;
      for (const x of [...(r?.entries ?? [])].reverse()) {
        let e = x.entry ?? x;
        if (e?.large) { const big = getRow(call, e.large); if (big) e = big.data; }
        const b = (e?.builds ?? []).find((y) => y.id === id);
        if (b && b.op === 'add') return { rev: e.rev, at: e.at, by: e.by, action: e.action };
      }
    }
  }
  return null;
}

/** Every outside call of a pass, in one place (tests pass their own). */
export async function defaultIo(env = process.env, dir = S.storeDir(env)) {
  const [BS, BG, BID, core, DF, B, P2] = await Promise.all(['framework/cli/builds-store.mjs', 'framework/cli/build-gate.mjs', 'framework/cli/build-id.mjs', 'framework/plan/builds-store-core.mjs', 'framework/core/data-files.mjs', 'framework/core/build-id.mjs', 'framework/core/pipeline-status.mjs'].map(mod));
  const remote = () => BS.tableOn() || ['cutover', 'rollback'].includes(BS.storeMode());
  const act = (a) => { appendFileSync(env.AXF_EXPECTED_STATE_ACT_LOG, `${JSON.stringify(a)}\n`); return { ok: true }; }; // axf-data: not data (test sink)
  const sd = env.AXF_SYSTEMD_DIR || '/etc/systemd/system';
  return {
    call: (req) => DF.callSync(req),
    /** Every build row of the store in use, and which store that is. */
    rows() { const s = BS.loadStore(); return { rows: s.builds ?? [], migrated: !!core.buildIdSince(s), key: 'builds/store.json', mode: BS.storeMode(), scratch: !!env.AXF_BUILDS_STORE }; },
    /** The provenance records of these ids (a missing record is null; an unreadable folder throws). */
    records(ids) { const names = new Set(BID.listNames({ env })); return new Map(ids.map((id) => [id, names.has(id) ? BID.readRecord(id, { env }) : null])); },
    /** The journal entry that added the row. */
    addEntry(id, at) {
      if (remote()) return remoteAddEntry((req) => DF.callSync(req), id, { at });
      const h = BS.journalOf(id); const e = h.find((x) => x.op === 'add') ?? h[0];
      return e ? { rev: e.rev, at: e.at, by: e.by, action: e.action } : null;
    },
    /** Park the row as Rejected. An ID reason is the intake gate's own park; the count is the same move with its own words. */
    quarantine(row, verdict, at) {
      if (SW.ID_REASONS.includes(verdict.reason)) {
        const r = BG.rejectBuild(row.id, { reason: verdict.reason, detail: `${verdict.detail} Found by the store watch.` }, { by: SW.BY, at });
        return r ? { ok: true, from: r.from } : { ok: false, from: '', error: 'the row is gone or already rejected' };
      }
      let out = { ok: false, from: '', error: 'the row is gone or already rejected' };
      BS.withStore((s) => {
        const b = core.buildById(s, row.id);
        if (!b || b.deleted || b.status === B.REJECTED_STATUS) return s;
        const from = b.status;
        if (P2.isP2(b)) { const t = P2.transition(b, B.REJECTED_STATUS, { at, by: SW.BY, why: verdict.detail }); if (t.ok) Object.assign(b, t.rec); else b.status = B.REJECTED_STATUS; } else b.status = B.REJECTED_STATUS;
        b.updatedAt = at;
        b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text: `Rejected: ${SW.REASONS[verdict.reason]} ${verdict.detail} Parked as Rejected by the store watch (was ${from}): it will not run until a person un-rejects it.`, at, by: SW.BY }];
        out = { ok: true, from };
        return s;
      }, { by: SW.BY, action: 'store-watch:quarantine', note: `${row.id}: ${verdict.reason}` });
      return out;
    },
    sessions: () => WD.listSessions().map((s) => s.name),
    units() { try { return readdirSync(sd).filter((f) => /\.(service|timer)$/.test(f)); } catch { return []; } },
    killSession: (name) => WD.killSession(name, env),
    stopUnit(unit) {
      if (env.AXF_EXPECTED_STATE_ACT_LOG) return act({ stop: 'unit', unit });
      const r = spawnSync(env.AXF_SYSTEMCTL || 'systemctl', ['stop', unit], { encoding: 'utf8', timeout: 30000 });
      return !r.error && r.status === 0 ? { ok: true } : { ok: false, error: String(r.stderr || r.error?.message || 'systemctl failed').trim().slice(0, 200) };
    },
    block(cause, at) {
      const { doc, fresh, again } = RC.record(WD.loadBlocks(dir), [cause], at);
      WD.writeState(WD.wfiles(dir).blocks, doc);
      return (fresh[0] ?? again[0])?.id ?? '';
    },
    send: (alert) => WD.sendFyi(alert, env, { dir }),
    // the one thing kept beside the expected-state file: since when the watch's own row could not be read, so that a
    // data store that is away is told once and not every minute (nothing else can remember it then)
    marked: () => readJson(join(dir, MARK_FILE)),
    mark(v) { if (v) WD.writeState(join(dir, MARK_FILE), v); else rmSync(join(dir, MARK_FILE), { force: true }); }, // axf-data: not data (host-local: it must work when the data layer is the thing that broke)
    self: () => env.AXF_SESSION || '',
  };
}

/** Stop the writer of a rogue row: its sessions, its units, and a block on the launcher. Never the Pipeline Autofixer. */
function stopWriter(writer, row, why, io, at) {
  if (writer.protected) return { ok: false, how: 'protected', protected: true, targets: [], block: '', error: 'the Pipeline Autofixer is never stopped', undo: [] };
  if (!writer.found) return { ok: false, how: 'none', targets: [], block: '', error: 'no journal entry names who added it', undo: [] };
  const t = SW.stopTargets(writer, { sessions: io.sessions(), units: io.units(), self: io.self() });
  const done = []; const failed = []; const undo = [];
  for (const s of t.sessions) { const r = io.killSession(s); (r.ok ? done : failed).push(`session ${s}${r.ok ? '' : ` (${r.error})`}`); }
  // a timer first, so it does not start the service again while the service is being stopped
  for (const u of [...t.units].sort((a, b) => Number(b.endsWith('.timer')) - Number(a.endsWith('.timer')))) {
    const r = io.stopUnit(u); (r.ok ? done : failed).push(`unit ${u}${r.ok ? '' : ` (${r.error})`}`);
    if (r.ok && u.endsWith('.timer')) undo.push(`Start it again: systemctl start ${u}`);
  }
  let block = '';
  try { block = io.block({ launcher: writer.launcher, thing: RC.thingOf({ build: row.id || '(no id)' }), target: `row ${row.id || '(no id)'}`, action: 'rogue-row', why }, at); } catch (e) { failed.push(`block (${msg(e)})`); }
  if (block) undo.push(`Lift the block: node deploy/expected-state/watchdog.mjs clear ${block} --why "…"`);
  return { ok: done.length > 0, how: done.length ? 'stopped' : block ? 'blocked' : 'none', targets: done, block, undo,
    ...(failed.length ? { error: `could not stop ${failed.join(', ')}` } : done.length ? {} : { error: 'no running session or unit carries its name' }) };
}

/** One pass → the run: { at, dryRun, baseline, counts, store, events, lines, unreadable?, skipped? }. Never throws for a store that is away. */
export async function pass({ env = process.env, dir = S.storeDir(env), dryRun = null, io = null } = {}) {
  const at = nowIso(env);
  const settings = WD.loadSettings(dir);
  if (!settings.enabled) return { $axf: SW.SCHEMA, at, skipped: 'the watchdog is off (watchdog.mjs settings --enabled on)' };
  const dry = dryRun ?? settings.dryRun;
  const x = io ?? await defaultIo(env, dir);
  const { state } = S.load({ dir });
  const run = { $axf: SW.SCHEMA, at, dryRun: dry, baseline: false, counts: { rows: 0, fresh: 0, rogue: 0 }, store: null, events: [], lines: [], recorded: true };
  const tell = (e) => { if (!settings.notify) return { sent: false, why: 'notify is off' }; try { return x.send(SW.alertOf(e)); } catch (err) { return { sent: false, why: msg(err) }; } };
  const record = (e) => { try { putRow(x.call, SW.KEYS.event(e.id), e); } catch (err) { run.recorded = false; run.recordError = msg(err); } };
  const save = (st) => { try { putRow(x.call, SW.KEYS.state, { ...st, at, passes: st.passes + 1, last: { at, dryRun: dry, counts: run.counts, lines: run.lines.slice(0, 20) } }); } catch (err) { run.recorded = false; run.recordError = msg(err); } };
  // a thing that stays wrong pass after pass (unreadable, the wrong store) is one event and one alert until it is right again
  const standing = (st, slot, kind, detail) => {
    const open = st ? st[slot] : (x.marked?.() ?? null);
    const e = SW.normEvent({ id: open?.event || SW.eventId(kind, at), at: open?.since || at, kind, dryRun: dry, reason: kind, detail });
    if (!open) { e.alert = tell(e); record(e); }
    run.events.push(e); run.lines.push(SW.line(e));
    const flag = { since: open?.since || at, error: detail, alertedAt: open?.alertedAt || (e.alert?.sent ? at : ''), event: e.id };
    if (st) save({ ...st, [slot]: flag }); else { try { x.mark?.(flag); } catch { /* told again next pass */ } }
    return run;
  };

  // 1. the watch's own row, 2. the store's rows: either one unreadable = nothing is judged, nothing is stopped
  let st = null; let seen = null; let fresh = []; let records = new Map(); let error = '';
  try { st = SW.normWatch(getRow(x.call, SW.KEYS.state)?.data); } catch (e) { error = `the store watch's own row cannot be read (${msg(e)})`; }
  if (!error) { try { seen = x.rows(); } catch (e) { error = msg(e) || 'the store did not answer'; } }
  if (!error) { try { fresh = SW.freshRows(seen.rows, st.known); records = fresh.length ? x.records(fresh.map((r) => r.id).filter(Boolean)) : new Map(); } catch (e) { error = `the build ID records cannot be read (${msg(e)})`; } }
  if (error) { run.unreadable = true; return standing(st, 'unreadable', 'store-unreadable', error); }
  st.unreadable = null;
  try { if (x.marked?.()) x.mark(null); } catch { /* stays until the next readable pass */ }

  // 3. is it the store the expected state names?
  const active = SW.activeCheck(state.store, seen);
  if (!active.ok) { run.mismatch = true; return standing(st, 'mismatch', 'store-mismatch', active.why); }
  st.mismatch = null;

  // 4. the rows
  const d = SW.decide({ state, rows: seen.rows, known: st.known, records, migrated: seen.migrated });
  run.baseline = d.baseline; run.store = d.store; run.counts = { rows: d.known.length, fresh: d.fresh.length, rogue: d.rogue.length };
  for (const v of d.rogue) {
    const id = SW.eventId('rogue-row', `${v.row.id}|${v.row.createdAt}`);
    let had = null; try { had = getRow(x.call, SW.KEYS.event(id))?.data ?? null; } catch { /* judged again below; the alert key is the same */ }
    if (had && (had.dryRun === dry || had.quarantine?.ok)) { run.events.push(SW.normEvent(had)); continue; } // told already
    let entry = null; let traceError = '';
    try { entry = x.addEntry(v.row.id, at); } catch (e) { traceError = msg(e); }
    const writer = { ...SW.writerOf(entry), ...(traceError ? { error: traceError } : {}) };
    const e = SW.normEvent({ id, at, kind: 'rogue-row', dryRun: dry, row: v.row, reason: v.reason, detail: v.detail, writer });
    if (!dry) {
      try { e.quarantine = x.quarantine(v.row, v, at); } catch (err) { e.quarantine = { ok: false, from: '', error: msg(err) }; }
      try { e.stop = stopWriter(writer, v.row, `${SW.REASONS[v.reason]} ${v.detail}`, x, at); } catch (err) { e.stop = { ok: false, how: 'none', targets: [], block: '', undo: [], error: msg(err) }; }
    }
    if (!had) e.alert = tell(e); else e.alert = had.alert ?? null; // a dry-run event acted on later is not told twice
    record(e);
    run.events.push(e); run.lines.push(SW.line(e));
  }
  save({ ...st, known: d.known, count: d.store.actual, baselineAt: st.baselineAt || at });
  return run;
}

/** The recorded events, newest first, and the watch's own row. Throws ExpectedStateError('unavailable') when the data store is away. */
export async function events({ env = process.env, limit = 50, io = null } = {}) {
  const call = io?.call ?? (await defaultIo(env)).call;
  const n = Math.max(1, Math.min(Number(limit) || 50, SW.EVENTS_MAX));
  try {
    const items = []; let after = '';
    for (;;) { const l = call({ op: 'list', ns: SW.KEYS.ns, prefix: SW.KEYS.prefix, after }); items.push(...(l?.items ?? []).filter((i) => !i.deleted && String(i.path).endsWith('.json'))); if (!l?.next) break; after = l.next; }
    const rows = items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, n).map((i) => SW.normEvent(getRow(call, `${SW.KEYS.ns}/${i.path}`)?.data)).filter(Boolean);
    const st = SW.normWatch(getRow(call, SW.KEYS.state)?.data);
    return { $axf: SW.SCHEMA, events: rows.sort((a, b) => b.at.localeCompare(a.at)), lines: rows.map(SW.line),
      state: { at: st.at, baselineAt: st.baselineAt, passes: st.passes, rows: st.known?.length ?? null, count: st.count, unreadable: st.unreadable, mismatch: st.mismatch, last: st.last } };
  } catch (e) {
    if (e instanceof C.ExpectedStateError) throw e;
    throw new C.ExpectedStateError('unavailable', `the store watch's rows cannot be read: ${msg(e)}`);
  }
}

/** `expected-state.mjs watch …` */
export async function main(argv, env = process.env) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const say = (o, text) => process.stdout.write(json ? `${JSON.stringify({ ok: true, ...o })}\n` : `${text}\n`);
  const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'list';
  if (cmd === 'run') {
    const r = await pass({ env, dryRun: args.includes('--dry-run') ? true : null });
    say(r, r.skipped ? `skipped: ${r.skipped}` : [`store watch ${r.dryRun ? 'dry run' : 'pass'} ${r.at}: ${r.unreadable ? 'the store could not be read' : r.mismatch ? 'not the active store' : r.baseline ? `baseline, ${r.counts.rows} rows` : `${r.counts.rows} rows, ${r.counts.fresh} new, ${r.counts.rogue} nobody asked for`}`,
      ...r.lines.map((l) => `  ${l}`), r.recorded ? '' : `  NOT recorded: ${r.recordError}`].filter(Boolean).join('\n'));
    return 0;
  }
  if (cmd === 'list') {
    const r = await events({ env, limit: flag('--limit') });
    const s = r.state;
    say(r, [s.at ? `last pass ${s.at}${s.last?.dryRun ? ' (dry run)' : ''}: ${s.rows ?? 0} rows${s.unreadable ? ` · unreadable since ${s.unreadable.since}` : ''}${s.mismatch ? ` · not the active store since ${s.mismatch.since}` : ''}` : 'no pass yet',
      ...(r.events.length ? r.events.map((e) => `${e.at} ${SW.line(e)}`) : ['no events'])].join('\n'));
    return 0;
  }
  throw new C.ExpectedStateError('usage', 'watch [--limit n] | watch run [--dry-run]');
}
