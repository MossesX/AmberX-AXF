#!/usr/bin/env node
/**
 * transcript — the Pipeline Autofixer's transcript tailer: the headless session's input and output for the live
 * terminal pane, and the run's cost and tokens.
 *
 * Brett, Nov 28 2026: "Live terminal pane: the headless session's full input and output, streaming."
 *
 *   node apps/console-web/plugins/pipeline-autofixer/transcript.mjs <command>
 *
 *   follow --run <id> --file <stream-json log> [--model opus|fable] [--once] [--poll <ms>]
 *       Tail the headless claude session's `--output-format stream-json` log. Every event becomes terminal chunks
 *       { runId, seq, stream, text, at }, written as rows of autofix_terminal, and every usage event keeps the run's
 *       costUsd / tokens current. Runs until SIGTERM / SIGINT (`--once`: read to the end of the log and exit).
 *   tail --run <id> [--after <seq>] [--limit <n>]
 *       Print the run's chunks after `seq`, one JSON object per line, oldest first.
 *
 * Streams. `in` is what goes into the session: prompts, and the input of every tool call it makes. `out` is what comes
 * back: assistant text and thinking, tool results, errors, session start / end lines, and any line of the log that is
 * not JSON (stderr the launcher mixed in).
 *
 * Secrets. Every chunk goes through the session@1 redaction (framework/core/session-schema.mjs `redact`: keys, tokens,
 * bearer headers, URL credentials, `password=…` values → `[redacted:<id>]`), and a tool input drops the value of every
 * secret-looking key the way the console terminal's call lines do (console-terminal `summarise_args`).
 *
 * Data: through framework/core/data-files.mjs only (`pluginData('pipeline-autofixer')`, namespace
 * plugins/pipeline-autofixer), so the mode of the namespace decides where it lives: rows of autofix_terminal on
 * axf-data, never a JSON document of the whole transcript.
 *   terminal/<runId>/<seq>.json   autofix_terminal   { runId, seq, stream: in | out, text, at } (+ `cursor` on the last
 *                                                    row of each batch, kept in the row's `extra`)
 *   runs.json                     autofix_runs       the run's row: costUsd (never goes down) and tokens
 * Rows are written in batches (every BATCH_MS, or BATCH_MAX chunks): the batch in parallel, its last row after the
 * rest, so the cursor is only ever stored when every row before it is.
 *
 * Restarts and rotation. The cursor on the last row of a batch says where the tailer is: the log (path, inode, a hash
 * of its first bytes), the byte offset, the token totals and the usage already counted per message. A restarted tailer
 * reads the newest cursor and carries on from that byte with the next seq, so nothing is written twice and nothing is
 * counted twice. A restarted session (a new log, or the same path started again) continues the same run: seq goes on,
 * cost adds up. A rotated log (renamed away, or truncated in place) is read to its end through the open handle, then
 * the new file from its first byte.
 *
 * Cost. Each assistant message reports its usage; stream-json repeats the message once per content block, so usage is
 * counted once per message id (the largest figures seen). Tokens are priced with framework/schemas/model-pricing.json
 * by the model family of the message (fable, opus, sonnet), else `--model`, else the run's model.
 *
 * Exit codes: 0 done, 1 failed, 2 usage. AXF_AUTOFIX_NOW (ISO time) pins the clock (tests).
 */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { pluginData, listSync, flush as flushMirrors } from '../../../../framework/core/data-files.mjs';
import { redact } from '../../../../framework/core/session-schema.mjs';

const FOLDER = 'pipeline-autofixer';
const RUNS_KEY = 'runs.json';
export const EXIT = { ok: 0, failed: 1, usage: 2 };
/** Characters in one row; a longer text is cut into rows on line ends. */
export const CHUNK_MAX = 4000;
/** Characters kept of one event's text (a tool result, a file written): the head and the tail, the middle counted. */
export const EVENT_MAX = 60000;
export const BATCH_MS = 400;
export const BATCH_MAX = 200;
const WRITE_PARALLEL = 16;
const POLL_MS = 250;
const RUN_WRITE_MS = 3000;
const SEQ_PAD = 6;
const HEAD_BYTES = 1024;
const READ_BYTES = 1 << 20;
const LINE_MAX_BYTES = 256 << 20;
const MESSAGES_KEPT = 32;
const CURSOR_LOOKBACK = 500;
/** The console terminal's secret-looking argument keys (console-terminal/server/nav.py SECRET_KEY). */
const SECRET_KEY = /(token|secret|password|passwd|key|auth|cookie|credential|bearer)/i;
const TOKEN_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'];

class Usage extends Error {}

const PRICING = JSON.parse(readFileSync(new URL('../../../../framework/schemas/model-pricing.json', import.meta.url), 'utf8'));

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isoOf = (v) => { if (typeof v !== 'string' || !v) return ''; const t = Date.parse(v); return Number.isNaN(t) ? '' : new Date(t).toISOString(); };
const clock = (env = process.env) => isoOf(env.AXF_AUTOFIX_NOW) || new Date().toISOString();
const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const usd = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v) * 1e4) / 1e4 : 0);

// ---------------------------------------------------------------- pricing (pure)

export const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** A model id or name → its family in model-pricing.json (`claude-fable-5-2` → `fable`), '' when it has no price. */
export function modelFamily(model) {
  const m = String(model || '').toLowerCase();
  return Object.keys(PRICING.models).find((k) => m.includes(k)) || '';
}

/** A message's `usage` block → token counts. */
export function tokensOf(usage) {
  const u = isObj(usage) ? usage : {};
  return {
    input: count(u.input_tokens), output: count(u.output_tokens),
    cacheRead: count(u.cache_read_input_tokens), cacheWrite: count(u.cache_creation_input_tokens),
  };
}

/** USD for token counts on a model family (unrounded; 0 for a family with no price). */
export function priceOf(tokens, family) {
  const p = PRICING.models[family];
  if (!p) return 0;
  return TOKEN_KINDS.reduce((sum, k) => sum + (count(tokens?.[k]) * p[k]) / 1e6, 0);
}

// ---------------------------------------------------------------- events → chunks (pure)

/** Mask secrets in one text (session@1 redaction). */
export const mask = (text) => redact(String(text ?? ''));

/** A tool input with the value of every secret-looking key dropped (any depth). */
export function maskInput(v, depth = 0) {
  if (Array.isArray(v)) return depth > 8 ? [] : v.map((x) => maskInput(x, depth + 1));
  if (!isObj(v)) return v;
  if (depth > 8) return {};
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY.test(k) && x != null && x !== '' ? '[redacted]' : maskInput(x, depth + 1);
  return out;
}

/** Keep the head and the tail of a very long text and say how much was left out. */
export function clip(text, max = EVENT_MAX) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6); const tail = max - head;
  return `${s.slice(0, head)}\n… ${s.length - max} characters left out …\n${s.slice(-tail)}`;
}

/** Cut a text into rows of at most `max` characters, on a line end when there is one in the second half. */
export function splitText(text, max = CHUNK_MAX) {
  const out = [];
  let s = String(text ?? '');
  while (s.length > max) {
    let cut = s.lastIndexOf('\n', max - 1) + 1;
    if (cut < max / 2) cut = max;
    out.push(s.slice(0, cut));
    s = s.slice(cut);
  }
  if (s) out.push(s);
  return out;
}

/** The text of a content value: a string, or blocks of text / images / anything else. */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content.map((b) => {
    if (typeof b === 'string') return b;
    if (b?.type === 'text') return String(b.text ?? '');
    if (b?.type === 'image') return '[image]';
    if (b?.type === 'tool_reference') return `[tool ${b.tool_name ?? ''}]`;
    return b == null ? '' : JSON.stringify(b);
  }).filter(Boolean).join('\n');
}

/** One tool call as the terminal shows it: a shell command as `$ …`, anything else as its name and inputs. */
export function toolInputText(name, input) {
  const tool = String(name || 'tool');
  const inp = isObj(input) ? maskInput(input) : {};
  if (tool === 'Bash' && typeof inp.command === 'string') return `$ ${inp.command}`;
  const lines = Object.entries(inp).map(([k, v]) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.includes('\n') ? `  ${k}:\n${s.split('\n').map((l) => `    ${l}`).join('\n')}` : `  ${k}: ${s}`;
  });
  return [`> ${tool}`, ...lines].join('\n');
}

/** The session's closing line. */
function resultText(ev) {
  const bits = [];
  if (Number.isFinite(ev.num_turns)) bits.push(`${ev.num_turns} turns`);
  if (Number.isFinite(ev.duration_ms)) bits.push(`${Math.round(ev.duration_ms / 1000)} s`);
  const failed = ev.is_error === true || (typeof ev.subtype === 'string' && ev.subtype !== 'success');
  const head = `[session ${failed ? `failed: ${ev.subtype || 'error'}` : 'ended'}${bits.length ? ` · ${bits.join(' · ')}` : ''}]`;
  const body = typeof ev.result === 'string' ? ev.result : Array.isArray(ev.errors) ? ev.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') : '';
  return body ? `${head}\n${body}` : head;
}

/**
 * One line of the log → what it means for the terminal and the cost (pure):
 *   { parts: [{ stream, text }], at, usage: { id, model, tokens } | null, model }
 * `parts` are unmasked and uncut; `chunksOf` does both. A line that is not JSON is output as it stands.
 */
export function readEvent(line) {
  const none = { parts: [], at: '', usage: null, model: '' };
  const raw = String(line ?? '').replace(/\r$/, '');
  if (!raw.trim()) return none;
  let ev;
  try { ev = JSON.parse(raw); } catch { return { ...none, parts: [{ stream: 'out', text: raw }] }; }
  if (!isObj(ev)) return { ...none, parts: [{ stream: 'out', text: raw }] };
  const at = isoOf(ev.timestamp) || isoOf(ev.at);
  const parts = [];
  const add = (stream, text) => { const t = String(text ?? ''); if (t.trim()) parts.push({ stream, text: t }); };
  const msg = isObj(ev.message) ? ev.message : {};
  switch (ev.type) {
    case 'system': {
      if (ev.subtype === 'init') add('out', `[session ${ev.session_id || ''} started${ev.model ? ` · ${ev.model}` : ''}${ev.cwd ? ` · ${ev.cwd}` : ''}]`);
      else if (ev.subtype === 'compact_boundary') add('out', '[conversation compacted]');
      else if (ev.subtype === 'api_retry' || ev.subtype === 'api_error') add('out', `[${ev.subtype.replace('_', ' ')}${ev.error ? `: ${typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error)}` : ''}]`);
      else if (typeof ev.content === 'string' || typeof ev.text === 'string') add('out', ev.content ?? ev.text);
      return { parts, at, usage: null, model: ev.subtype === 'init' ? String(ev.model || '') : '' };
    }
    case 'user': {
      const c = msg.content ?? ev.content;
      if (typeof c === 'string') add('in', c);
      else if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === 'tool_result') add('out', `${b.is_error ? 'Error: ' : ''}${contentText(b.content)}`);
          else add('in', contentText([b]));
        }
      }
      return { parts, at, usage: null, model: '' };
    }
    case 'assistant': {
      for (const b of Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : []) {
        if (b?.type === 'text') add('out', b.text);
        else if (b?.type === 'thinking') add('out', b.thinking ? `[thinking] ${b.thinking}` : '');
        else if (b?.type === 'tool_use' || b?.type === 'server_tool_use') add('in', toolInputText(b.name, b.input));
        else if (b?.type !== 'redacted_thinking') add('out', contentText([b]));
      }
      if (typeof ev.error === 'string' && ev.error) add('out', `Error: ${ev.error}`);
      const usage = isObj(msg.usage) ? { id: String(msg.id || ev.uuid || ''), model: String(msg.model || ''), tokens: tokensOf(msg.usage) } : null;
      return { parts, at, usage, model: '' };
    }
    case 'result':
      add('out', resultText(ev));
      return { parts, at, usage: null, model: '' };
    case 'prompt': case 'input':
      add('in', ev.text ?? ev.prompt ?? contentText(ev.content));
      return { parts, at, usage: null, model: '' };
    case 'error':
      add('out', `Error: ${typeof ev.error === 'string' ? ev.error : ev.message && typeof ev.message === 'string' ? ev.message : JSON.stringify(ev.error ?? ev)}`);
      return { parts, at, usage: null, model: '' };
    default:
      // partial-message deltas, rate-limit notes and anything newer: the full message follows, nothing to show
      return { ...none, at };
  }
}

/** The parts of one event → masked rows without seq: [{ stream, text }]. */
export function chunksOf(parts) {
  const out = [];
  for (const p of parts) for (const text of splitText(clip(mask(p.text)))) out.push({ stream: p.stream === 'in' ? 'in' : 'out', text });
  return out;
}

// ---------------------------------------------------------------- the tailer's state (pure)

/** What the tailer knows between two lines: the next seq, the totals and the usage counted per message. */
export function emptyTally(model = '') {
  return { seq: 0, model: String(model || ''), tokens: emptyTokens(), cost: 0, messages: [] };
}

/** Count one usage report. A message seen again adds only what grew. Mutates and returns `tally`. */
export function countUsage(tally, usage, fallbackModel = '') {
  if (!usage) return tally;
  const family = modelFamily(usage.model) || modelFamily(tally.model) || modelFamily(fallbackModel);
  const i = usage.id ? tally.messages.findIndex((m) => m.id === usage.id) : -1;
  const prev = i >= 0 ? tally.messages[i].tokens : emptyTokens();
  const next = emptyTokens(); const grew = emptyTokens();
  for (const k of TOKEN_KINDS) { next[k] = Math.max(count(prev[k]), usage.tokens[k]); grew[k] = next[k] - count(prev[k]); tally.tokens[k] += grew[k]; }
  tally.cost += priceOf(grew, family);
  if (usage.id) {
    if (i >= 0) tally.messages.splice(i, 1);
    tally.messages.push({ id: usage.id, tokens: next });
    if (tally.messages.length > MESSAGES_KEPT) tally.messages.splice(0, tally.messages.length - MESSAGES_KEPT);
  }
  return tally;
}

/**
 * Feed one log line: returns the rows it makes ({ runId, seq, stream, text, at }) and moves the tally (seq, usage).
 * `now` stamps an event that carries no time of its own.
 */
export function feedLine(tally, line, { runId, now, model = '' }) {
  const ev = readEvent(line);
  if (ev.model) tally.model = ev.model;
  countUsage(tally, ev.usage, model);
  return chunksOf(ev.parts).map((c) => ({ runId, seq: ++tally.seq, stream: c.stream, text: c.text, at: ev.at || now }));
}

// ---------------------------------------------------------------- store (data-files only)

const seqName = (seq) => `${String(seq).padStart(SEQ_PAD, '0')}.json`;
const seqOfName = (name) => { const m = /^(\d+)\.json$/.exec(name); return m ? Number(m[1]) : 0; };

/** The plugin's terminal rows and run row, through the data layer. */
export function store(env = process.env) {
  const d = pluginData(FOLDER, env);
  const dir = (runId) => `terminal/${slug(runId) || 'run'}`;
  const key = (runId, seq) => `${dir(runId)}/${seqName(seq)}`;
  const seqs = (runId) => listSync(d.path(dir(runId))).map(seqOfName).filter((n) => n > 0).sort((a, b) => a - b);
  return {
    d, key, seqs,
    /** Rows after `after`, oldest first, at most `limit` (0 = all). */
    async chunks(runId, { after = 0, limit = 0 } = {}) {
      let want = seqs(runId).filter((n) => n > after);
      if (limit > 0) want = want.slice(0, limit);
      const rows = [];
      for (let i = 0; i < want.length; i += WRITE_PARALLEL) rows.push(...await Promise.all(want.slice(i, i + WRITE_PARALLEL).map((n) => d.readJson(key(runId, n), null))));
      return rows.filter(isObj).map(({ cursor, ...row }) => row);
    },
    /** The newest stored cursor and its seq: { seq, cursor } (seq = the newest row when none carries one). */
    async resume(runId) {
      const all = seqs(runId);
      for (const n of all.slice(-CURSOR_LOOKBACK).reverse()) {
        const row = await d.readJson(key(runId, n), null);
        if (isObj(row?.cursor)) return { seq: n, cursor: row.cursor };
      }
      return { seq: all.length ? all[all.length - 1] : 0, cursor: null };
    },
    /** Write one batch: every row in parallel, the last one (it carries the cursor) once the rest are in. */
    async write(rows, cursor) {
      if (!rows.length) return;
      const body = rows.slice(0, -1); const last = rows[rows.length - 1];
      for (let i = 0; i < body.length; i += WRITE_PARALLEL) await Promise.all(body.slice(i, i + WRITE_PARALLEL).map((r) => d.writeJson(key(r.runId, r.seq), r, 0)));
      await d.writeJson(key(last.runId, last.seq), { ...last, cursor }, 0);
    },
    /** The run's row, or null. */
    async run(runId) { const doc = await d.readJson(RUNS_KEY, null); return (Array.isArray(doc?.runs) ? doc.runs : []).find((r) => r?.id === runId) ?? null; },
    /** Keep the run's cost and tokens current. The cost never goes down; a run with no row yet is left for later. */
    async saveCost(runId, { costUsd, tokens }) {
      const want = (row) => ({ ...row, costUsd: Math.max(usd(row.costUsd), usd(costUsd)), tokens: { ...tokens } });
      const stale = (row) => { const w = want(row); return usd(row.costUsd) !== w.costUsd || JSON.stringify(row.tokens ?? null) !== JSON.stringify(w.tokens); };
      const row = await this.run(runId);
      if (!row || !stale(row)) return false;
      await d.updateJson(RUNS_KEY, (doc) => (Array.isArray(doc?.runs) ? { ...doc, runs: doc.runs.map((r) => (r?.id === runId ? want(r) : r)) } : doc));
      return true;
    },
  };
}

// ---------------------------------------------------------------- the log file

/** A hash of the first `len` bytes of an open file: the same log is the same head, whatever its inode. */
function headHash(fd, len) {
  if (len <= 0) return '';
  const buf = Buffer.alloc(len);
  const n = readSync(fd, buf, 0, len, 0);
  return createHash('sha1').update(buf.subarray(0, n)).digest('hex');
}

/**
 * Complete lines of an open file from `offset`: { lines: [{ text, end }], offset } where `end` is the byte after the
 * line. `final` (a rotated file, nothing more will be written) also takes a last line with no line end.
 */
function readLines(fd, offset, { final = false } = {}) {
  const size = fstatSync(fd).size;
  const lines = [];
  let pos = offset;
  let want = READ_BYTES;
  while (pos < size) {
    const len = Math.min(want, size - pos);
    const buf = Buffer.alloc(len);
    const n = readSync(fd, buf, 0, len, pos);
    if (n <= 0) break;
    let start = 0;
    for (let nl = buf.indexOf(10, start); nl >= 0 && nl < n; nl = buf.indexOf(10, start)) {
      lines.push({ text: buf.toString('utf8', start, nl), end: pos + nl + 1 });
      start = nl + 1;
    }
    if (start > 0) { pos += start; want = READ_BYTES; continue; }
    // no line end in this read: the rest of the file, a line longer than the read, or a line still being written
    if (pos + n >= size) { if (final) { lines.push({ text: buf.toString('utf8', 0, n), end: pos + n }); pos += n; } break; }
    if (want >= LINE_MAX_BYTES) { pos += n; lines.push({ text: `[a line of more than ${LINE_MAX_BYTES} bytes was skipped]`, end: pos }); want = READ_BYTES; continue; }
    want *= 2;
  }
  return { lines, offset: pos };
}

// ---------------------------------------------------------------- follow

/** Wait `ms`, or until `signal` aborts. */
function sleep(ms, signal) {
  return new Promise((res) => {
    const done = () => { clearTimeout(t); signal?.removeEventListener('abort', done); res(); };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Tail `file` for run `runId` until `signal` aborts (or the end of the log with `once`). Returns
 * { chunks, seq, costUsd, tokens } for what this call wrote.
 */
export async function follow({ runId, file, model = '', once = false, pollMs = POLL_MS, env = process.env, s = store(env), signal, log = () => {} }) {
  if (!runId) throw new Usage('follow needs --run <id>');
  if (!file) throw new Usage('follow needs --file <stream-json log>');

  const from = await s.resume(runId);
  const runRow = await s.run(runId);
  const fallbackModel = model || runRow?.model || '';
  const tally = emptyTally(from.cursor?.model || '');
  tally.seq = from.seq;
  if (from.cursor) {
    for (const k of TOKEN_KINDS) tally.tokens[k] = count(from.cursor.tokens?.[k]);
    tally.cost = Number(from.cursor.cost) > 0 ? Number(from.cursor.cost) : 0;
    tally.messages = Array.isArray(from.cursor.messages) ? from.cursor.messages.filter((m) => m?.id).map((m) => ({ id: String(m.id), tokens: { ...emptyTokens(), ...m.tokens } })) : [];
  }

  let fd = -1; let ino = 0; let offset = 0; let head = '';
  let pending = []; let lastFlush = Date.now(); let lastRunWrite = 0; let costDirty = !!from.cursor; let written = 0;

  const cursorNow = () => ({
    file, ino, offset, head: fd >= 0 ? headHash(fd, Math.min(HEAD_BYTES, offset)) : '', headLen: Math.min(HEAD_BYTES, offset),
    model: tally.model, tokens: { ...tally.tokens }, cost: tally.cost, messages: tally.messages,
  });
  const flushRows = async () => {
    lastFlush = Date.now();
    if (!pending.length) return;
    const rows = pending; pending = [];
    await s.write(rows, cursorNow());
    written += rows.length;
  };
  const flushCost = async (force = false) => {
    if (!costDirty || (!force && Date.now() - lastRunWrite < RUN_WRITE_MS)) return;
    lastRunWrite = Date.now();
    try { await s.saveCost(runId, { costUsd: usd(tally.cost), tokens: tally.tokens }); costDirty = false; } catch (e) { log(`run cost not saved: ${e.code ? `${e.code}: ` : ''}${e.message}`); }
  };
  /** Read what the open file has from `offset`; rows are flushed between lines only, so a cursor is always a line end. */
  const drain = async (final = false) => {
    if (fd < 0) return 0;
    const before = tally.cost;
    const r = readLines(fd, offset, { final });
    for (const l of r.lines) {
      pending.push(...feedLine(tally, l.text, { runId, now: clock(env), model: fallbackModel }));
      offset = l.end;
      if (pending.length >= BATCH_MAX) await flushRows();
    }
    if (tally.cost !== before || r.lines.length) costDirty = true;
    return r.lines.length;
  };
  /** Open the log as it is now. `resume`: the stored cursor decides whether this is the file it was reading. */
  const open = (resume) => {
    let next;
    try { next = openSync(file, 'r'); } catch { return false; }
    const st = fstatSync(next);
    fd = next; ino = st.ino; offset = 0;
    const c = resume && from.cursor;
    if (c && c.file === file && count(c.offset) <= st.size) {
      const sameHead = count(c.headLen) > 0 && headHash(fd, count(c.headLen)) === c.head;
      if (sameHead || (c.ino === st.ino && !count(c.headLen))) offset = count(c.offset);
    }
    head = offset > 0 ? headHash(fd, Math.min(HEAD_BYTES, offset)) : '';
    return true;
  };
  const close = () => { if (fd >= 0) { try { closeSync(fd); } catch { /* already closed */ } fd = -1; } };

  let first = true;
  try {
    for (;;) {
      if (fd < 0) { if (open(first)) first = false; }
      let read = 0;
      if (fd >= 0) {
        let st = null;
        try { st = statSync(file); } catch { /* renamed away, the new one is not there yet */ }
        if (st && st.ino !== ino) {
          // rotated: the old file through the open handle to its end, then the new one from its first byte
          await drain(true); await flushRows(); close(); first = false;
          continue;
        }
        // truncated in place: shorter than what was read, or (rewritten to the same length or past it between two
        // polls) the first bytes are no longer the ones that were read
        if (st && (st.size < offset || (offset > 0 && headHash(fd, Math.min(HEAD_BYTES, offset)) !== head))) offset = 0;
        read = await drain(false);
        if (read || !offset) head = offset > 0 ? headHash(fd, Math.min(HEAD_BYTES, offset)) : '';
      }
      if (pending.length && (once || Date.now() - lastFlush >= BATCH_MS)) await flushRows();
      await flushCost(once);
      if (signal?.aborted || (once && !read)) break;
      if (!read) await sleep(pollMs, signal);
    }
  } finally {
    await flushRows();
    await flushCost(true);
    close();
  }
  return { chunks: written, seq: tally.seq, costUsd: usd(tally.cost), tokens: { ...tally.tokens } };
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (eq >= 0) out.flags[name] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out.flags[name] = argv[++i];
    else out.flags[name] = true;
  }
  return out;
}
const text = (args, k) => { const v = args.flags[k]; return v === true || v == null ? '' : String(v); };
const whole = (args, k) => { const v = text(args, k); if (!v) return 0; if (!/^\d+$/.test(v)) throw new Usage(`--${k} takes a whole number`); return Number(v); };

const HELP = `transcript: the Pipeline Autofixer's terminal and cost tailer
  follow --run <id> --file <stream-json log> [--model opus|fable] [--once] [--poll <ms>]
  tail --run <id> [--after <seq>] [--limit <n>]        (one JSON chunk per line)`;

/** Run one command. Returns the exit code; output goes through `write` (stdout by default). */
export async function main(argv = process.argv.slice(2), { env = process.env, write = (x) => process.stdout.write(x), writeErr = (x) => process.stderr.write(x), s, signal } = {}) {
  const args = parseArgs(argv);
  try {
    switch (args._[0]) {
      case 'follow': {
        let sig = signal; let off = () => {};
        if (!sig) {
          const ac = new AbortController(); sig = ac.signal;
          const stop = () => ac.abort();
          process.once('SIGTERM', stop); process.once('SIGINT', stop);
          off = () => { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); };
        }
        try {
          const r = await follow({
            runId: text(args, 'run'), file: text(args, 'file'), model: text(args, 'model'), once: args.flags.once != null,
            pollMs: whole(args, 'poll') || POLL_MS, env, s: s ?? store(env), signal: sig, log: (m) => writeErr(`transcript: ${m}\n`),
          });
          write(`${JSON.stringify(r)}\n`);
        } finally { off(); }
        return EXIT.ok;
      }
      case 'tail': {
        const runId = text(args, 'run');
        if (!runId) throw new Usage('tail needs --run <id>');
        const rows = await (s ?? store(env)).chunks(runId, { after: whole(args, 'after'), limit: whole(args, 'limit') });
        write(rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
        return EXIT.ok;
      }
      case undefined: case 'help': case '--help': write(`${HELP}\n`); return args._[0] ? EXIT.ok : EXIT.usage;
      default: throw new Usage(`unknown command "${args._[0]}"\n${HELP}`);
    }
  } catch (e) {
    if (e instanceof Usage) { writeErr(`transcript: ${e.message}\n`); return EXIT.usage; }
    writeErr(`transcript: ${e.code ? `${e.code}: ` : ''}${e.message}\n`);
    return EXIT.failed;
  } finally {
    await flushMirrors();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => { process.exitCode = code; });
}
