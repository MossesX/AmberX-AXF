#!/usr/bin/env node
/**
 * clear-ghost-build — archive one build the readers cannot reach, and list the others like it.
 *
 * A ghost is a row of the builds table (build-item@1, framework/cli/build-items.mjs) that the pipeline summary shows as
 * open (it reads the whole table) while build detail, archive and the Active tab cannot open it: they read one build
 * store profile, and the row sits in another one or carries a tag they do not match. Nothing runs for it.
 *
 *   node deploy/expected-state/clear-ghost-build.mjs archive <build-id> --note "why" [--by who] [--dry] [--json]
 *       Finds the row by id across the WHOLE table (every build store profile, whatever its tag), then archives it
 *       through the builds store write path (framework/cli/builds-store.mjs setFlowStatus → withStore): every guard of
 *       a store write applies, the row is patched against the etag it was read at, and the write is one journal line
 *       that carries the note. The note is also put on the build record. The store is opened on the profile the row
 *       really lives in (AXF_BUILD_STORE_PROFILE in a child process: the saved active profile is not changed). When that
 *       is not the active profile the write is sealed off: no exports, no build hooks, no live publish, no projection
 *       (see ISOLATED), and the one row the summaries read is patched on its own.
 *       Refused when the build has a live tmux session or claude -p process, when the id matches more than one row, or
 *       when no note is given. --dry shows the row and the move, and writes nothing.
 *
 *   node deploy/expected-state/clear-ghost-build.mjs list [--status building,split,pending] [--json]
 *       Reads only. Every row whose build status is one of those, with no live tmux session and no claude -p process,
 *       that build detail cannot open (deploy/pipeline-status/status.mjs reads the active profile: a row in any other
 *       profile is not found).
 *
 * Expected state (expected-state@1): builds and sessions are read from the builds store, nothing is kept on a list, so
 * an archive needs no `finish` first. When the document does name the build (an `allow` or `launch` entry), run
 * `node deploy/expected-state/expected-state.mjs finish <build> --why "…"` first: `archive` refuses until then.
 *
 * Exit 0 ok · 1 failed or refused · 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.AXF_ROOT || join(HERE, '..', '..'));
const lib = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export const GHOST_STATUSES = Object.freeze(['building', 'split', 'pending']);

/** Every build row of the whole table, whatever profile it lives in: [{ key, storeProfile, row, build }]. */
export async function allBuildRows() {
  const items = await lib('framework/cli/build-items.mjs');
  if (!items.tableOn()) throw new Error(`the builds table is not the store here (mode ${items.mode()}): nothing to look up`);
  const snap = items.call({ op: 'snapshot', ns: items.NS, prefixes: [items.PREFIX] });
  const out = [];
  for (const i of snap.items) {
    const row = i.data;
    if (!row || row.$axf !== items.SCHEMA || !row.build) continue;
    out.push({ key: i.key, storeProfile: str(row.profile) || str(i.key).split('/')[2], row, build: row.build });
  }
  return { rows: out, active: items.activeProfile(), mode: items.mode() };
}

/** What runs on this host for builds: tmux session names and the command lines of claude -p processes. */
export function liveNow() {
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const sessions = run('tmux', ['list-sessions', '-F', '#{session_name}']).split('\n').map((s) => s.trim()).filter(Boolean);
  const procs = run('ps', ['-eo', 'args']).split('\n').filter((l) => /(^|[\s/])claude(\s|$)/.test(l) && /\s-p(\s|$)/.test(l));
  return { sessions, procs };
}
/** The live session or process of one build ('' = none). A session is axf-<build>--<step>[--agent]; a process names it. */
export function liveOf(id, live) {
  const s = live.sessions.find((n) => n === `axf-${id}` || n.startsWith(`axf-${id}--`) || n === id || n.startsWith(`${id}--`));
  if (s) return `tmux ${s}`;
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const p = live.procs.find((l) => new RegExp(`(^|[^A-Za-z0-9._-])(axf-)?${esc}(--|[^A-Za-z0-9._-]|$)`).test(l));
  return p ? 'claude -p process' : '';
}

const tagsOf = (b) => (Array.isArray(b.profiles) && b.profiles.length ? b.profiles : b.profile ? [b.profile] : []).map(str);
const line = (r) => ({
  id: str(r.build.id), number: str(r.build.number), title: str(r.build.title), status: str(r.build.status),
  statusAt: str(r.build.statusAt || r.build.updatedAt), pr: str(r.build.pr), storeProfile: r.storeProfile, tags: tagsOf(r.build), key: r.key,
});

/** The open rows nothing runs for and detail cannot open. Reads only. */
export async function listGhosts({ statuses = GHOST_STATUSES, except = [] } = {}) {
  const { rows, active, mode } = await allBuildRows();
  const live = liveNow();
  const open = rows.filter((r) => !r.build.deleted && statuses.includes(str(r.build.status)));
  const ghosts = [];
  let withSession = 0; let reachable = 0;
  for (const r of open) {
    const l = liveOf(str(r.build.id), live);
    const detail = r.storeProfile === active; // build detail reads the active profile's rows and no others
    if (l) withSession += 1;
    if (detail) reachable += 1;
    if (l || detail || except.includes(r.build.id)) continue;
    ghosts.push(line(r));
  }
  ghosts.sort((a, b) => a.status.localeCompare(b.status) || b.statusAt.localeCompare(a.statusAt) || a.id.localeCompare(b.id));
  return { ok: true, mode, active, statuses, scanned: rows.length, open: open.length, withSession, reachable, ghosts, live: { sessions: live.sessions.length, procs: live.procs.length } };
}

/** Does the expected-state document name this build (an allow / launch entry)? → the matching entries. */
async function expectedEntries(id) {
  try {
    const es = await lib('deploy/expected-state/expected-state.mjs');
    const { state } = es.load();
    const glob = (m) => new RegExp(`^${str(m).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    const hit = (list, name) => (Array.isArray(list) ? list : []).filter((e) => e?.match && glob(e.match).test(name));
    return [...hit(state.builds, id).map((e) => `build ${e.match}`), ...hit(state.sessions, `axf-${id}--s1`).map((e) => `session ${e.match}`)];
  } catch { return []; }
}

/** Archive one build by id, wherever its row is. → { ok, dry, before, after, rev, journal } */
export async function archiveGhost(id, { note = '', by = '', dry = false } = {}) {
  if (!id) throw Object.assign(new Error('which build? (archive <build-id>)'), { usage: true });
  if (!note.trim()) throw Object.assign(new Error('an archive needs its reason: --note "…"'), { usage: true });
  const { rows, active } = await allBuildRows();
  const hits = rows.filter((r) => r.build.id === id || str(r.build.number) === id);
  if (!hits.length) return { ok: false, code: 'not_found', why: `no row of the builds table is build "${id}" (${rows.length} build rows looked at, every profile)` };
  if (hits.length > 1) return { ok: false, code: 'ambiguous', why: `"${id}" is ${hits.length} rows: ${hits.map((r) => r.key).join(', ')}. Nothing was changed.` };
  const hit = hits[0];
  const buildId = str(hit.build.id);
  const before = line(hit);
  if (before.status === 'archived') return { ok: true, already: true, before, why: `${buildId} is archived already` };
  const l = liveOf(buildId, liveNow());
  if (l) return { ok: false, code: 'live', before, why: `${buildId} has a live ${l}: it is not a ghost. Nothing was changed.` };
  const named = await expectedEntries(buildId);
  if (named.length) return { ok: false, code: 'expected', before, why: `the expected state names ${buildId} (${named.join(', ')}): run expected-state.mjs finish ${buildId} --why "…" first. Nothing was changed.` };
  if (dry) return { ok: true, dry: true, before, activeProfile: active, would: `${before.status} → archived in build store profile ${hit.storeProfile}` };

  // the write path: the builds store, opened on the profile the row lives in, in a child process sealed off from the
  // rest of the pipeline (ISOLATED below). The answer is the child's one JSON line
  const who = by || process.env.AXF_SESSION || 'clear-ghost-build';
  const at = new Date().toISOString();
  const text = `Archived as a ghost (${before.status} since ${before.statusAt || '?'}): ${note.trim()}`;
  const offActive = hit.storeProfile !== active;
  let r;
  try {
    const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), WRITE_CMD], {
      input: JSON.stringify({ id: buildId, by: who, why: note.trim(), text, at }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600000,
      env: { ...process.env, AXF_BUILD_STORE_PROFILE: hit.storeProfile, ...(offActive ? ISOLATED : {}) }, stdio: ['pipe', 'pipe', 'inherit'],
    });
    r = JSON.parse(out.trim().split('\n').pop());
  } catch (e) { return { ok: false, code: 'write_failed', before, why: `the builds store refused or failed the write: ${String(e.stderr || e.message).slice(0, 400)}` }; }
  if (!r.ok) return { ok: false, code: r.code || 'write_failed', before, why: r.why };
  const now = (await allBuildRows()).rows.find((x) => x.key === hit.key);
  const after = now ? line(now) : null;
  // the row every summary reads (the store's projection, off for this write): the same one-row patch the store makes
  let summary = 'unchanged (the store wrote it)';
  if (offActive && now) summary = await projectOne(now.build);
  return {
    ok: after?.status === 'archived', before, after, rev: r.rev, by: who, at,
    archivedFrom: str(r.archivedFrom), note: text, changed: r.changed, summaryRow: summary,
    journal: `builds journal ${at.slice(0, 7)}, store profile ${hit.storeProfile}, rev ${r.rev}, action clear-ghost:archive`,
  };
}

/*
 * A write to a profile that is NOT the active one must not reach the pipeline (found the hard way, Dec 8 2026: the first
 * run set AXF_BUILD_STORE_PROFILE in its own process and left everything else on). Three things leak otherwise:
 *   - the exports (pending.json, build-queue.json) are one set of files for every profile: written from this profile,
 *     every writer of the active profile takes them in as newer builds (absorbForeign) and copies the profile across;
 *   - the build hooks and the live publish start detached children that inherit the environment, so the orchestrator's
 *     `advance` then runs against this profile and starts dispatching its builds;
 *   - the store's projection sets the summary store's head rev to this profile's.
 * So: no exports, no hooks, no live publish, no projection, and the override lives in a child process that starts
 * nothing detached. The one row the summaries read is patched by projectOne, and only that row.
 */
const ISOLATED = Object.freeze({ AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_BUILD_ITEMS_PROJECT: '0' });
const WRITE_CMD = '--write-child';
const SUMMARY_KEY = 'builds/store.json';

/** The child: one archive through the store (stdin = { id, by, why, text, at }), one JSON line back. */
async function writeChild() {
  let req = ''; for await (const c of process.stdin) req += c;
  const { id, by, why, text, at } = JSON.parse(req);
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  try {
    const store = await lib('framework/cli/builds-store.mjs');
    const r = store.setFlowStatus(id, 'archived', {
      by, why, action: 'clear-ghost:archive',
      mutate: (b) => { b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text, at, by }]; },
    });
    out({ ok: true, rev: r.rev, archivedFrom: str(r.build?.archivedFrom), status: str(r.build?.status), changed: [id] });
  } catch (e) { out({ ok: false, code: e.code || 'refused', why: String(e.message).slice(0, 400) }); }
}

/** Put one build onto the summary store's row of the same id (data-patch@1, that row only, no head). */
async function projectOne(build) {
  try {
    const files = await lib('framework/core/data-files.mjs');
    const s = files.remoteStore();
    if (!s) return 'not written: axf-data is not configured here';
    const have = (await s.rows('builds', { id: [build.id], fields: ['id', 'rev', 'status'], limit: 2 })).rows[0];
    if (!have) return 'no summary row of this id: nothing to write';
    await s.patch(SUMMARY_KEY, { lists: { builds: [{ key: build.id, ifRev: have.rev, item: build }] } });
    return `patched (${have.status} → ${build.status})`;
  } catch (e) { return `NOT written (${e.code || 'error'}: ${String(e.message).slice(0, 200)}): the summary still shows the old status`; }
}

async function main(argv) {
  if (argv[0] === WRITE_CMD) { await writeChild(); return 0; }
  const args = argv.filter((a) => !a.startsWith('--'));
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : ''; };
  const has = (n) => argv.includes(`--${n}`);
  const flagValues = new Set(['note', 'by', 'status'].map(flag).filter(Boolean));
  const [cmd, id] = args.filter((a) => !flagValues.has(a));
  const json = has('json');
  const print = (o, text) => process.stdout.write(json ? `${JSON.stringify(o, null, 1)}\n` : `${text}\n`);
  const row = (g) => `${g.number || '-'}  ${g.id}  ${g.status}  since ${g.statusAt || '?'}  PR ${g.pr || '-'}  store ${g.storeProfile}  tag ${g.tags.join(',') || '-'}`;
  if (cmd === 'archive') {
    const r = await archiveGhost(id, { note: flag('note'), by: flag('by'), dry: has('dry') });
    print(r, !r.ok ? `refused (${r.code}): ${r.why}`
      : r.already ? r.why
        : r.dry ? `dry run, nothing written\n${row(r.before)}\nwould move: ${r.would}`
          : `archived ${r.after.id} (${r.after.number || 'no number'})\nbefore: ${row(r.before)}\nafter:  ${row(r.after)}\n${r.journal}\nnote: ${r.note}`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'list') {
    const statuses = flag('status') ? flag('status').split(',').map((s) => s.trim()).filter(Boolean) : GHOST_STATUSES;
    const r = await listGhosts({ statuses });
    print(r, [`${r.ghosts.length} row(s) ${statuses.join(' / ')} with no live session and no reachable detail (active profile ${r.active}; ${r.open} open of ${r.scanned} build rows; ${r.withSession} with a live session, ${r.reachable} detail can open)`, ...r.ghosts.map(row)].join('\n'));
    return 0;
  }
  process.stderr.write('usage: clear-ghost-build.mjs archive <build-id> --note "why" [--by who] [--dry] [--json]\n       clear-ghost-build.mjs list [--status building,split,pending] [--json]\n');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`clear-ghost-build: ${e.message}\n`); process.exitCode = e.usage ? 2 : 1; });
}
