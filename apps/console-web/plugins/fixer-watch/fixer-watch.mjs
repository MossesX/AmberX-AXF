#!/usr/bin/env node
/**
 * fixer-watch — the Fixer Watch page from a terminal: the same routes the page reads (fixer-run@1).
 *
 *   node apps/console-web/plugins/fixer-watch/fixer-watch.mjs <command>
 *
 *   runs                               every run, newest first, and which one is current
 *   state [run]                        one run folded into a fixer-run@1 document (default: the current run)
 *   tree [run]                         the plan tree as indented text: badge, title, time, cost
 *   events [run] [--since N] [--limit N] [--kinds output,say,…]
 *   watch [run] [--plain | --raw]      follow the live stream until the run ends (--plain: the plain-English lines,
 *                                      --raw: the terminal output; default both). Resumes after a drop
 *   health                             one sample of the host now
 *   source                             which fixer is watched and whether its logs are there
 *   kill --reason "…" --confirm        the kill switch: stops the fixer (both flags required)
 *
 * The page's own presses (expand, collapse, expand-all, collapse-all, select, tab, details, show-in-terminal) are
 * console actions: `axf fixer-watch <command>` runs them in the open console (plugin-commands@1).
 *
 * Reaches the console at AXF_CONSOLE_URL (default https://console.amberxai.com) with AXF_TOKEN. `--json` prints the raw
 * answer. Exit codes: 0 done, 1 failed, 2 usage.
 */
export const EXIT = { ok: 0, failed: 1, usage: 2 };
const FOLDER = 'fixer-watch';
const BADGE = { running: '…', passed: '✓', failed: '✗', skipped: '–' };

/** argv → { _: positionals, flags }. `--x v`, `--x=v`, a bare `--x` is true. */
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) out.flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out.flags[a.slice(2)] = argv[++i];
    else out.flags[a.slice(2)] = true;
  }
  return out;
}

const clock = (ms) => {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};
const usd = (n) => `$${(Number(n) || 0).toFixed(Number(n) > 0 && Number(n) < 0.1 ? 3 : 2)}`;

/** The plan tree of a folded document as lines of text: children indented under what caused them. */
export function treeLines(state) {
  const nodes = Array.isArray(state?.nodes) ? state.nodes : [];
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map();
  for (const n of nodes) { const p = n.parent && ids.has(n.parent) ? n.parent : ''; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(n); }
  const out = [];
  const walk = (parent, depth) => {
    for (const n of kids.get(parent) ?? []) {
      const cost = n.type === 'plan' ? n.subtreeCost?.usd : n.cost?.usd;
      const span = n.startedAt && n.endedAt ? clock(Date.parse(n.endedAt) - Date.parse(n.startedAt)) : '';
      out.push(`${'  '.repeat(depth)}${BADGE[n.status] ?? '?'} ${n.type === 'plan' ? 'PLAN ' : n.type === 'decision' ? '→ ' : ''}${n.title || n.id}${span ? `  ${span}` : ''}${cost > 0 ? `  ${usd(cost)}` : ''}`);
      walk(n.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

/** One run of the list as a line. */
export const runLine = (r, current) => `${r.id === current ? '*' : ' '} ${r.id}  ${r.state}${r.outcome ? ` (${r.outcome})` : ''}  ${clock(r.elapsedMs)}  ${usd(r.usd)}  ${r.title || ''}`.trimEnd();

/** Blocks of a text/event-stream → frames { id, event, data }; `rest` is the unfinished tail. */
export function sseFrames(text) {
  const frames = [];
  let buf = text.replace(/\r\n/g, '\n');
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const f = { id: 0, event: 'message', data: '' };
    for (const line of buf.slice(0, i).split('\n')) {
      if (line.startsWith('id:')) f.id = Number(line.slice(3).trim()) || 0;
      else if (line.startsWith('event:')) f.event = line.slice(6).trim();
      else if (line.startsWith('data:')) f.data += line.slice(5).replace(/^ /, '');
    }
    buf = buf.slice(i + 2);
    if (f.data) frames.push(f);
  }
  return { frames, rest: buf };
}

export async function main(argv = process.argv.slice(2), { env = process.env, write = (s) => process.stdout.write(s), writeErr = (s) => process.stderr.write(s), fetchImpl = fetch } = {}) {
  const args = parseArgs(argv);
  const [cmd, runArg] = args._;
  const base = `${String(env.AXF_CONSOLE_URL || 'https://console.amberxai.com').replace(/\/+$/, '')}/api/plugins/${FOLDER}`;
  const headers = { ...(env.AXF_TOKEN ? { authorization: `Bearer ${env.AXF_TOKEN}` } : {}) };
  const run = encodeURIComponent(runArg || 'current');
  const call = async (path, init = {}) => {
    const r = await fetchImpl(`${base}/${path}`, { ...init, headers: { ...headers, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) } });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok && body.ok !== false, status: r.status, body };
  };
  const done = (r, text) => {
    if (args.flags.json || !r.ok) write(`${JSON.stringify(r.body, null, 2)}\n`); else write(text.endsWith('\n') ? text : `${text}\n`);
    if (!r.ok) writeErr(`fixer-watch: ${r.body.message || r.body.detail || `the console answered ${r.status}`}\n`);
    return r.ok ? EXIT.ok : EXIT.failed;
  };

  try {
    switch (cmd) {
      case 'runs': { const r = await call('runs'); return done(r, (r.body.runs ?? []).map((x) => runLine(x, r.body.current)).join('\n') || 'no fixer run yet'); }
      case 'state': { const r = await call(`run/${run}/state`); return done(r, JSON.stringify(r.body, null, 2)); }
      case 'tree': { const r = await call(`run/${run}/state`); return done(r, treeLines(r.body).join('\n') || 'no plan yet'); }
      case 'events': {
        const q = new URLSearchParams();
        for (const k of ['since', 'limit', 'kinds']) if (typeof args.flags[k] === 'string') q.set(k, args.flags[k]);
        const r = await call(`run/${run}/events?${q}`);
        return done(r, (r.body.items ?? []).map((e) => JSON.stringify(e)).join('\n'));
      }
      case 'health': {
        const r = await call('health');
        const h = r.body;
        return done(r, `cpu ${h.cpuPct}%  load ${h.load1} on ${h.cores} cores  memory ${Math.round((h.memUsedBytes / (h.memTotalBytes || 1)) * 100)}%  disk free ${(h.diskFreeBytes / 2 ** 30).toFixed(1)} GB on ${h.mount}`);
      }
      case 'source': { const r = await call('source'); return done(r, JSON.stringify(r.body, null, 2)); }
      case 'kill': {
        const reason = typeof args.flags.reason === 'string' ? args.flags.reason.trim() : '';
        if (args.flags.confirm !== true || !reason) { writeErr('fixer-watch kill: stops the fixer. Give both --reason "why" and --confirm.\n'); return EXIT.usage; }
        const r = await call('kill', { method: 'POST', body: JSON.stringify({ confirm: true, reason, ...(runArg ? { run: runArg } : {}) }) });
        return done(r, r.body.message || 'The fixer was stopped.');
      }
      case 'watch': {
        const plain = args.flags.plain === true || args.flags.raw !== true;
        const raw = args.flags.raw === true || args.flags.plain !== true;
        let cursor = 0;
        let ended = false;
        const show = (e) => {
          if (e.kind === 'snapshot') {
            if (plain) for (const s of e.state?.says ?? []) write(`• ${s.text}\n`);
            if (raw && !plain) for (const o of e.state?.output ?? []) write(o.text);
            ended = e.state?.run?.state === 'ended';
          } else if (e.kind === 'say' && plain) write(`${raw ? '\n' : ''}• ${e.text}\n`);
          else if (e.kind === 'output' && raw) write(e.text);
          else if (e.kind === 'run' && e.state === 'ended') { ended = true; write(`\nrun ended: ${e.outcome}${e.why ? ` (${e.why})` : ''}\n`); }
        };
        for (let wait = 1000; !ended;) {
          const r = await fetchImpl(`${base}/run/${run}/stream`, { headers: { ...headers, ...(cursor ? { 'last-event-id': String(cursor) } : {}) } }).catch(() => null);
          if (r?.status === 404) { writeErr('fixer-watch: no fixer run yet\n'); return EXIT.failed; }
          if (r?.ok && r.body) {
            wait = 1000;
            let buf = '';
            const dec = new TextDecoder();
            for await (const chunk of r.body) {
              const { frames, rest } = sseFrames(buf + dec.decode(chunk, { stream: true }));
              buf = rest;
              for (const f of frames) { let e; try { e = JSON.parse(f.data); } catch { continue; } if (f.id > cursor || e.kind === 'snapshot') { cursor = Math.max(cursor, f.id); show(e); } }
            }
          }
          if (ended) break;
          await new Promise((res) => setTimeout(res, wait));
          wait = Math.min(30_000, wait * 2);
        }
        return EXIT.ok;
      }
      default:
        writeErr('usage: fixer-watch.mjs runs | state [run] | tree [run] | events [run] [--since N] [--limit N] [--kinds a,b] | watch [run] [--plain|--raw] | health | source | kill --reason "…" --confirm   [--json]\n');
        return EXIT.usage;
    }
  } catch (e) {
    writeErr(`fixer-watch: ${e?.message ?? e}\n`);
    return EXIT.failed;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(await main());
