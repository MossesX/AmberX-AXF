/**
 * events.mjs — the pipeline's activity feed (pipeline-events@1): what happened, newest last, from three sources.
 *
 *   the builds journal   every write to a build (status changes, steps ticked, notes, held, archived): who and when
 *   the lander log       what the lander did on each tick that did something (idle "nothing to land" lines are left out)
 *   the watchdog log     every pass of the VPS watchdog that found something, one event per thing
 *
 *   eventsSince(cursor, { limit, env }) → { $axf, events: [event…] (oldest first), cursor, generatedAt, sources }
 *   event = { id, at, source: builds | lander | watchdog, service, build, kind, text, by }
 *
 * The cursor is opaque text: hand back the one you got and you get only what happened since (`since cursor`). No
 * cursor = the newest `limit` events. It holds a place in each source (the journal's sequence number, the time of the
 * last lander and watchdog line read), so a source that was away for a while is caught up when it is back.
 * `sources` says, per source, `ok` or why it could not be read here; the others are still answered.
 * Read-only. Test seams: AXF_LANDER_LOG, AXF_EXPECTED_STATE_DIR, AXF_BUILDS_STORE (a local journal).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'pipeline-events@1';
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const list = (v) => (Array.isArray(v) ? v : []);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

// ------------------------------------------------------------------ the cursor

/** The cursor as text ↔ { j: [month, seq], l: lastLanderAt, w: lastWatchdogAt }. A cursor that cannot be read is no cursor. */
export const encodeCursor = (c) => Buffer.from(JSON.stringify(c)).toString('base64url');
export function decodeCursor(text) {
  if (!text) return null;
  try {
    const c = JSON.parse(Buffer.from(str(text, 600), 'base64url').toString('utf8'));
    if (!c || typeof c !== 'object' || !Array.isArray(c.j) || !/^\d{4}-\d{2}$/.test(str(c.j[0])) || !Number.isInteger(c.j[1]) || c.j[1] < 0) return null;
    return { j: [c.j[0], c.j[1]], l: str(c.l, 40), w: str(c.w, 40) };
  } catch { return null; }
}

// ------------------------------------------------------------------ source 1: the builds journal (pure part)

const STATUS_WORDS = { queued: 'queued', running: 'building', failed: 'failed', archived: 'archived', landed: 'landed', rejected: 'rejected' };
/** One journal entry ({ seq, at, by, entry: { action, note, builds: [{ id, op, diff | after }] } }) → its events. */
export function journalEvents(row) {
  const e = row?.entry ?? {}; const at = str(row?.at || e.at, 40); const by = str(e.by || row?.by, 80);
  const out = [];
  const builds = list(e.builds);
  builds.forEach((b, i) => {
    const id = str(b?.id, 200); if (!id) return;
    const set = b.diff?.set ?? {}; const after = b.after ?? null;
    const parts = [];
    const status = str(set.status ?? (b.op === 'add' || b.op === 'create' ? after?.status : ''), 40);
    if (b.op === 'add' || b.op === 'create') parts.push(`created${after?.title ? `: ${str(after.title, 120)}` : ''}`);
    if (status && !(b.op === 'add' || b.op === 'create')) parts.push(`status → ${STATUS_WORDS[status] ?? status}${set.failedFrom ? ` (at ${set.failedFrom})` : ''}`);
    const pipe = set.pipeline && typeof set.pipeline === 'object' ? set.pipeline : null;
    if (pipe && 'heldAt' in pipe) parts.push(pipe.heldAt ? `held${pipe.heldBy ? ` by ${str(pipe.heldBy, 60)}` : ''}${pipe.heldWhy ? `: ${str(pipe.heldWhy, 120)}` : ''}` : 'released from hold');
    const ticked = list(b.diff?.steps?.set).filter((s) => s?.done === true && s.doneAt && Math.abs(Date.parse(s.doneAt) - Date.parse(at)) < 120e3).map((s) => str(s.id, 20));
    if (ticked.length) parts.push(`step ${ticked.join(', ')} done`);
    const notes = list(b.diff?.append?.notes).map((n) => str(n?.text, 240)).filter(Boolean);
    if (notes.length) parts.push(notes.at(-1));
    if (b.op === 'remove' || b.op === 'delete') parts.push('removed');
    if (!parts.length) parts.push(str(e.note, 160) && builds.length === 1 ? str(e.note, 160) : str(e.action, 60) || 'changed');
    const created = b.op === 'add' || b.op === 'create';
    const kind = created ? 'created' : status === 'failed' ? 'failed' : status === 'landed' ? 'landed' : status ? 'status' : pipe && 'heldAt' in pipe ? 'hold' : ticked.length ? 'step' : notes.length ? 'note' : 'change';
    out.push({ id: `j:${str(row.month, 7)}:${row.seq}:${i}`, at, source: 'builds', service: /^lander/.test(str(e.action)) ? 'lander' : /watchdog/.test(by) ? 'watchdog' : 'orchestrator', build: id, kind, text: parts.join(' · '), by, action: str(e.action, 60) });
  });
  if (!builds.length && str(e.note)) out.push({ id: `j:${str(row.month, 7)}:${row.seq}:0`, at, source: 'builds', service: 'orchestrator', build: '', kind: 'change', text: str(e.note, 240), by, action: str(e.action, 60) });
  return out;
}

// ------------------------------------------------------------------ source 2: the lander log (pure part)

/** Lines the lander writes on a tick that did nothing: not events. */
export const LANDER_IDLE = /^\s*-?\s*(nothing to land|the lander is switched off|paused)\b/i;
/** The lander's log text → events (`<ISO> <build | -> <text>`), idle lines left out. */
export function landerEvents(text) {
  const out = []; let n = 0;
  for (const line of str(text, 4e6).split('\n')) {
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[3].replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!rest || LANDER_IDLE.test(m[2] === '-' ? rest : `${m[2]} ${rest}`) || (m[2] === '-' && LANDER_IDLE.test(rest))) continue;
    const build = m[2] === '-' ? '' : m[2];
    const kind = /\bfailed\b/i.test(rest) ? 'failed' : /\blanded\b/i.test(rest) ? 'landed' : /\bfix\b/i.test(rest) ? 'fix' : /\bmerg/i.test(rest) ? 'merge' : /\bCI\b/.test(rest) ? 'ci' : 'lander';
    out.push({ id: `l:${m[1]}:${n++}`, at: m[1], source: 'lander', service: 'lander', build, kind, text: str(rest, 300), by: 'lander' });
  }
  return out;
}

// ------------------------------------------------------------------ source 3: the watchdog log (pure part)

/** The VPS watchdog's run log (one JSON run per line) → one event per thing a pass found. */
export function watchdogEvents(text) {
  const out = [];
  // a finding that is still there on the next pass is one event, not one per pass (the watchdog runs on every pull):
  // only what the pass before did not already say is new
  let before = new Set();
  for (const line of str(text, 4e6).split('\n')) {
    if (!line.trim()) continue;
    let run; try { run = JSON.parse(line); } catch { continue; }
    if (!run?.at || !Array.isArray(run.actions)) continue;
    const said = new Set(run.actions.filter((a) => a && a.kind !== 'skip').map((a) => `${a.kind}|${a.target}`));
    const was = before; before = said;
    run.actions.forEach((a, i) => {
      if (!a || a.kind === 'skip' || was.has(`${a.kind}|${a.target}`)) return;
      const lineText = str(list(run.lines)[i] || `${a.kind} ${a.target}: ${a.why}`, 300);
      out.push({ id: `w:${run.at}:${i}`, at: str(run.at, 40), source: 'watchdog', service: 'expected-state-watchdog', build: str(a.build, 200), kind: str(a.kind, 40), text: `${run.dryRun ? '(dry run) ' : ''}${lineText}`, by: 'expected-state-watchdog' });
    });
  }
  return out;
}

// ------------------------------------------------------------------ reading the sources

const tailText = (file, bytes = 262144) => { const st = statSync(file); const buf = readFileSync(file); return buf.subarray(Math.max(0, st.size - bytes)).toString('utf8'); };

/** Journal rows after [month, seq] (or the newest `tail` when seq is null). → { rows: [{ month, seq, at, by, entry }], month, seq } */
async function readJournal({ month, seq, tail, limit, now }) {
  const BS = await mod('framework/cli/builds-store.mjs');
  const remote = BS.tableOn() || ['cutover', 'rollback'].includes(BS.storeMode());
  const cur = monthOf(now);
  const months = seq === null ? [cur] : month === cur ? [cur] : [month, cur];
  const rows = []; let lastMonth = month || cur; let lastSeq = seq ?? 0;
  for (const m of months) {
    const since = m === month && seq !== null ? seq : 0;
    let got = [];
    if (remote) {
      const files = await mod('framework/core/data-files.mjs');
      const st = files.remoteStore();
      try { got = (await st.read(`builds/journal/${m}`, seq === null ? { tail } : { since, limit })).entries.map((e) => ({ month: m, seq: e.seq, at: e.at, by: e.by, entry: e.entry })); }
      catch (e) { if (e?.code !== 'not_found') throw e; }
    } else {
      // a local journal (a test, a dev machine): every part of the month, the store's own revision as the sequence
      const parts = BS.journalParts();
      const lines = Object.keys(parts).filter((k) => k === m || k.startsWith(`${m}-p`)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).flatMap((k) => BS.journalPartText(k).split('\n'));
      const all = lines.flatMap((l) => { if (!l.trim()) return []; try { const e = JSON.parse(l); return Number.isInteger(e.rev) ? [{ month: m, seq: e.rev, at: e.at, by: e.by, entry: e }] : []; } catch { return []; } });
      got = seq === null ? all.slice(-tail) : all.filter((r) => r.seq > since).slice(0, limit);
    }
    rows.push(...got);
    if (got.length) { lastMonth = m; lastSeq = got.at(-1).seq; } else if (m !== month) { lastMonth = m; lastSeq = 0; }
  }
  return { rows, month: lastMonth, seq: lastSeq };
}

/** Where the lander's log is read from: its own file on the host, else the copy the host keeps for the console. */
export function landerLogFile(env = process.env) {
  if (env.AXF_LANDER_LOG) return env.AXF_LANDER_LOG;
  if (existsSync('/var/log/axf-lander.log')) return '/var/log/axf-lander.log';
  return join(sharedDir(env), 'lander-log.txt');
}
function sharedDir(env) {
  if (env.AXF_PIPELINE_STATUS_DIR) return resolve(env.AXF_PIPELINE_STATUS_DIR);
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'pipeline-status') : join(env.HOME || '/root', '.axf', 'pipeline-status');
}
/**
 * Host only: keep the lander log's tail (idle lines dropped) in the hub data folder, so a console in a container can
 * read it. Called by the status writer every minute. → the number of lines kept
 */
export function mirrorLanderLog(env = process.env, { lines = 400 } = {}) {
  const src = env.AXF_LANDER_LOG || '/var/log/axf-lander.log';
  if (!existsSync(src)) return 0;
  const keep = tailText(src, 1 << 20).split('\n').filter((l) => /^\d{4}-/.test(l) && !LANDER_IDLE.test(l.replace(/^\S+\s+\S+\s+/, ''))).slice(-lines);
  const out = join(sharedDir(env), 'lander-log.txt');
  // axf-data: not data (a derived copy of a host log, rewritten every minute for the console to read)
  mkdirSync(dirname(out), { recursive: true }); writeFileSync(`${out}.tmp`, `${keep.join('\n')}\n`); renameSync(`${out}.tmp`, out);
  return keep.length;
}
function watchdogLogFile(env) {
  if (env.AXF_EXPECTED_STATE_DIR) return join(resolve(env.AXF_EXPECTED_STATE_DIR), 'watchdog.jsonl');
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'expected-state', 'watchdog.jsonl') : join(env.HOME || '/root', '.axf', 'expected-state', 'watchdog.jsonl');
}

/**
 * The feed. `cursor` = the text a former answer gave ('' = the newest `limit` events). Filters: `build` (one build's
 * events), `service` (lander | watchdog | orchestrator | expected-state-watchdog), `source`.
 */
export async function eventsSince(cursor = '', { limit = DEFAULT_LIMIT, build = '', service = '', source = '', env = process.env, now = Date.now() } = {}) {
  const lim = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(limit)) || DEFAULT_LIMIT));
  const c = decodeCursor(cursor);
  const sources = {}; const events = [];
  const next = c ? { j: [...c.j], l: c.l, w: c.w } : { j: [monthOf(now), 0], l: '', w: '' };
  try {
    const r = await readJournal({ month: c?.j[0] ?? '', seq: c ? c.j[1] : null, tail: lim, limit: MAX_LIMIT, now });
    for (const row of r.rows) events.push(...journalEvents(row));
    next.j = [r.month, r.seq]; sources.builds = 'ok';
  } catch (e) { sources.builds = str(e?.message || e, 200) || 'could not be read'; }
  for (const [key, name, file, parse] of [['l', 'lander', landerLogFile(env), landerEvents], ['w', 'watchdog', watchdogLogFile(env), watchdogEvents]]) {
    try {
      if (!existsSync(file)) { sources[name] = `not there yet (${file})`; continue; }
      const all = parse(tailText(file));
      const fresh = c ? all.filter((e) => e.at > (c[key] || '')) : all.slice(-lim);
      events.push(...fresh);
      if (all.length) next[key] = all.at(-1).at > (next[key] || '') ? all.at(-1).at : next[key];
      sources[name] = 'ok';
    } catch (e) { sources[name] = str(e?.message || e, 200) || 'could not be read'; }
  }
  let out = events.filter((e) => (!build || e.build === build) && (!service || e.service === service) && (!source || e.source === source));
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
  if (!c && out.length > lim) out = out.slice(-lim);
  return { $axf: SCHEMA, events: out, cursor: encodeCursor(next), generatedAt: new Date(now).toISOString(), sources };
}

/** The feed in plain lines (the CLI and voice). */
export const eventLines = (events) => list(events).map((e) => `${str(e.at, 19).replace('T', ' ')}  ${str(e.service, 12).padEnd(12)} ${e.build ? `${e.build}: ` : ''}${e.text}`);
