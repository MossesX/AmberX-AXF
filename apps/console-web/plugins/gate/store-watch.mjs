#!/usr/bin/env node
/**
 * Store watch (VPS Configuration → Store watch): what the every-minute builds store check found, read-only.
 *
 * The expected-state store watch (deploy/expected-state, `expected-state.mjs watch run`, timer
 * axf-expected-state-store-watch) keeps its rows on the data store (data-store@1, namespace `builds`):
 *   builds/store-watch/state.json            its own row: when it last looked, how many rows, unreadable / mismatch since
 *   builds/store-watch/events/<id>.json      one row per event (expected-state-store-event@1): a row nobody asked for
 *                                            (`rogue-row`), a store it could not read, a store that is not the active one
 * This file reads those rows through data-store@1 (framework/core/data-files.mjs callSync) and nothing else, and shapes
 * them for the tab, the route (GET /api/plugins/gate/store-watch) and the MCP tool vps_store_watch. It writes nothing.
 *
 *   node store-watch.mjs status [--limit n] [--json]      gate-store-watch@1
 * Test seam: AXF_DATA_CALL_SYNC names another data-call helper (as for every callSync reader).
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'gate-store-watch@1';
export const KEYS = Object.freeze({ ns: 'builds', prefix: 'store-watch/events/', state: 'builds/store-watch/state.json' });
export const KINDS = Object.freeze(['rogue-row', 'store-unreadable', 'store-mismatch']);
/** The watch runs every minute: a last check older than this is called late. */
export const STALE_MS = 5 * 60 * 1000;
export const LIMIT_MAX = 500;
const REASONS = Object.freeze({
  'missing-id': 'It has no build ID.',
  'bad-format': 'Its build ID is not one the build ID maker gives.',
  'not-from-plan-studio': 'Its build ID was not made in Plan Studio.',
  'not-in-expected-state': 'It is not in the expected state.',
});

const str = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const fail = (code, message) => Object.assign(new Error(message), { code });

/** What was stopped, as people read it (the watch's own words: deploy/expected-state/store-watch-core.mjs line()). */
export function stoppedText(e) {
  const x = obj(e); const st = obj(x.stop);
  if (x.kind !== 'rogue-row') return 'Nothing: an unreadable or other store stops nothing.';
  if (x.dryRun) return 'Nothing (dry run).';
  if (st.protected) return 'Nothing: the writer is the Pipeline Autofixer, which is never stopped.';
  const targets = Array.isArray(st.targets) ? st.targets.map((t) => str(t, 200)).filter(Boolean) : [];
  if (st.ok && targets.length) return targets.join(', ');
  return `Nothing: ${str(st.error) || 'nothing running carries its name'}${st.block ? ` (launcher blocked: ${str(st.block, 120)})` : ''}`;
}

export function quarantineText(e) {
  const x = obj(e); const q = obj(x.quarantine);
  if (x.kind !== 'rogue-row') return '';
  if (x.dryRun) return 'Would be quarantined (dry run).';
  return q.ok ? `Quarantined (Rejected, was ${str(q.from, 40) || 'unknown'}).` : `Not quarantined: ${str(q.error) || 'no answer'}.`;
}

/** One stored event → the row the tab and the tool show. Unknown kinds and rows without an id are dropped. */
export function eventView(raw) {
  const e = obj(raw);
  if (!KINDS.includes(e.kind) || !str(e.id)) return null;
  const row = obj(e.row); const w = obj(e.writer); const a = obj(e.alert);
  const writer = w.found ? str(w.by, 160) : '';
  return {
    id: str(e.id, 80), at: str(e.at, 40), kind: e.kind, dryRun: e.dryRun === true,
    row: e.row ? { id: str(row.id, 200), title: str(row.title, 200), status: str(row.status, 40), createdAt: str(row.createdAt, 40) } : null,
    reason: str(e.reason, 60), reasonText: REASONS[e.reason] ?? str(e.detail, 600), detail: str(e.detail, 600),
    writer, writerText: writer ? `${writer}${w.action ? ` (${str(w.action, 80)}${w.rev ? `, journal rev ${Number(w.rev) || 0}` : ''})` : ''}` : (e.kind === 'rogue-row' ? 'Unknown: no journal entry names who added it.' : ''),
    launcher: str(obj(w.launcher).key, 160),
    stopped: stoppedText(e), stopOk: obj(e.stop).ok === true, stopTargets: Array.isArray(obj(e.stop).targets) ? e.stop.targets.map((t) => str(t, 200)) : [],
    quarantined: obj(e.quarantine).ok === true, quarantineText: quarantineText(e),
    alertSent: a.sent === true, alertText: a.sent === true ? 'Sent to the phone.' : `Not sent${str(a.why) ? `: ${str(a.why)}` : ''}.`,
  };
}

/** The watch's own row → its current state: never-run, ok, late, unreadable, mismatch. */
export function stateView(raw, { now = Date.now() } = {}) {
  const s = obj(raw);
  const at = str(s.at, 40); const last = obj(s.last);
  const flag = (v) => (obj(v).since ? { since: str(v.since, 40), error: str(v.error, 300), alertedAt: str(v.alertedAt, 40) } : null);
  const unreadable = flag(s.unreadable); const mismatch = flag(s.mismatch);
  const rows = Array.isArray(s.known) ? s.known.length : null;
  const late = !!at && Date.parse(at) && now - Date.parse(at) > STALE_MS;
  const state = !at ? 'never' : unreadable ? 'unreadable' : mismatch ? 'mismatch' : late ? 'late' : 'ok';
  const text = {
    never: 'The store watch has not run yet.',
    unreadable: `The builds store could not be read since ${unreadable?.since}${unreadable?.error ? `: ${unreadable.error}` : ''}. Nothing is stopped while it cannot be read.`,
    mismatch: `The builds store in use is not the one the expected state names (since ${mismatch?.since})${mismatch?.error ? `: ${mismatch.error}` : ''}. Nothing is judged.`,
    late: `The last check was at ${at}; it runs every minute, so the timer may be stopped.`,
    ok: `Watching${rows !== null ? ` ${rows} rows` : ''}${last.dryRun ? ' (dry run: nothing is changed)' : ''}.`,
  }[state];
  return { state, text, lastCheck: at || null, baselineAt: str(s.baselineAt, 40) || null, passes: Number(s.passes) || 0, rows, count: Number.isFinite(Number(s.count)) && s.count !== null ? Number(s.count) : null, dryRun: last.dryRun === true, unreadable, mismatch };
}

/** One row of the data store, or null. */
function getRow(call, key) {
  try { return call({ op: 'get', key })?.data ?? null; } catch (e) { if (e?.code === 'not_found') return null; throw e; }
}

/** gate-store-watch@1: the state and the events, newest first. Throws { code: 'unavailable' } when the data store is away. */
export async function status({ limit = 100, call = null, now = Date.now() } = {}) {
  const n = Math.max(1, Math.min(Number(limit) || 100, LIMIT_MAX));
  const c = call ?? (await import('../../../../framework/core/data-files.mjs')).callSync;
  try {
    const items = []; let after = '';
    for (let page = 0; page < 100; page += 1) {
      const l = c({ op: 'list', ns: KEYS.ns, prefix: KEYS.prefix, ...(after ? { after } : {}) });
      items.push(...(l?.items ?? []).filter((i) => !i.deleted && String(i.path).endsWith('.json')));
      if (!l?.next) break; after = l.next;
    }
    const events = [];
    for (const i of items.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))) {
      if (events.length >= n) break;
      const e = eventView(getRow(c, `${KEYS.ns}/${i.path}`)); if (e) events.push(e);
    }
    events.sort((a, b) => b.at.localeCompare(a.at));
    const st = stateView(getRow(c, KEYS.state), { now });
    return { ok: true, $axf: SCHEMA, at: new Date(now).toISOString(), ...st, events, counts: { events: events.length, rogue: events.filter((e) => e.kind === 'rogue-row').length, total: items.length } };
  } catch (e) {
    throw fail('unavailable', `The store watch's rows cannot be read: ${String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 300)}`);
  }
}

export function line(r) {
  const head = `store watch: ${r.text}${r.lastCheck ? ` Last check ${r.lastCheck}.` : ''}`;
  if (!r.events.length) return `${head}\nno events`;
  return [head, ...r.events.map((e) => `${e.at} ${e.kind === 'rogue-row' ? `row ${e.row?.id || '(no id)'} by ${e.writer || 'unknown'}: stopped ${e.stopped} · alert ${e.alertSent ? 'sent' : 'not sent'}` : `${e.kind}: ${e.detail}`}`)].join('\n');
}

export async function main(argv) {
  const asJson = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const i = args.indexOf('--limit'); const limit = i >= 0 ? args[i + 1] : undefined;
  const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'status';
  try {
    if (cmd !== 'status') throw fail('invalid', 'axf gate store-watch [status] [--limit n]');
    const r = await status({ limit });
    console.log(asJson ? JSON.stringify(r) : line(r)); return 0;
  } catch (e) {
    if (asJson) console.log(JSON.stringify({ ok: false, code: e.code || 'failed', message: e.message })); else console.error(e.message);
    return e.code === 'invalid' ? 2 : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c));
