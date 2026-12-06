#!/usr/bin/env node
/**
 * Lander stall rule of the Pipeline 2.0 watchdog (lander-stall@1): the lander saying the same thing pass after pass
 * with nothing about the build changing is a stall, and the watchdog acts on it and alerts the phone.
 *
 * Seen Dec 5 2026 (X Gallery, PR #1105): a fetch failed, main was merged from a stale ref, and from then on the lander
 * printed "fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only" every
 * minute. The build kept the active place, so nothing else was launched and every slot sat free. Nothing noticed.
 *
 * What a pass is: the lander prints one summary line per tick, `<time> <build> <status> <line>[ ERROR <error>]`
 * (deploy/lander/run.mjs main; the service appends it to /var/log/axf-lander.log). parsePasses() reads the tail of that
 * log; where there is no log, the lander's service record (lander-service@1, <lander dir>/service.json) is the newest
 * pass. Each pass is remembered with the build's PR and head as they were when the watchdog saw it (pr from the builds
 * store, head from the landing record and the local remote ref of the landing branch).
 *
 * detectStall(passes, { n }) is pure: the same line n passes in a row with no change of head sha, PR or status.
 *   A line that says real work is under way (CI is running, a fix session works, waiting for an account) only counts
 *   as a stall after `workingPasses` passes; a build that already stopped for Brett has had its own alert and is left alone.
 *
 * pass() is the runner (one hook line in layer2.mjs run). On a stall:
 *   1. the row `lander/stalls/<build>.json` is written through framework/core/data-files.mjs:
 *      { $axf, id, build, line, passes, since, lastSeenAt, state: 'stalled' | 'cleared', action, alertedAt, clearedBy, clearedAt }
 *   2. the action: one lander tick for that build (`run.mjs tick --only <build>`: it fetches main again and, since
 *      the stale-main fix, merges main on that pass). Its result is the row's `action`.
 *   3. one alert to the phone per stall (notify type watchdog.lander-stall), a note on the build, a line in the
 *      watchdog's action log.
 *   While the stall lasts the row's passes and lastSeenAt follow; nothing is sent twice. When the line, the head, the PR
 *   or the status changes the row is cleared (clearedBy: watchdog). A row cleared by hand (the console, the CLI, the
 *   systems check) re-arms the rule: only passes after `clearedAt` count, so n more of them are a new stall.
 *
 *   node deploy/watchdog/lander-stall.mjs scan [--json]     what the rule sees now; nothing changes
 *
 * Settings (the watchdog's settings.json, `layer2.mjs set`): landerStall (false = off), landerStallPasses (n, default 5),
 * landerStallWorkingPasses (default 90), landerStallFreshMin (a build whose last pass is older is not looked at, default 10).
 * Environment: AXF_LANDER_LOG (the lander's log), AXF_LANDER_DIR (its data folder), AXF_LANDER_STALLS_DIR (the rows'
 * folder; tests), AXF_LAND_REPO (the checkout whose remote refs give the head).
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DF from '../../framework/core/data-files.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), '../..');
export const SCHEMA = 'lander-stall@1';
export const NAMESPACE = 'lander/stalls';
export const BY = 'watchdog';
export const DEFAULTS = Object.freeze({ enabled: true, n: 5, workingPasses: 90, freshMin: 10 });
/** Passes kept per build: enough for the longest limit, with room. */
const KEEP = 240;
/** Lines that say work is under way: the same line for a long time is normal (a CI run, a fix session). */
export const WORKING = [/^CI is running\b/, /\bfix session\b.*\bworks on\b/, /\bwaits for an account\b/, /^failed, attempt \d+: /];
/** Lines of a build that already stopped for a person: it has had its own alert; repeating is all it can do. */
export const STOPPED = [/\bstopped, needs Brett\b/];
/** Statuses the lander is finished with. */
const DONE = new Set(['landed', 'archived', 'rejected', 'done']);
const BUILD_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;

const str = (v, n = 1000) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const int = (v, d) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? x : d; };

export function normSettings(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { enabled: r.landerStall !== false, n: Math.max(2, int(r.landerStallPasses, DEFAULTS.n)), workingPasses: Math.max(2, int(r.landerStallWorkingPasses, DEFAULTS.workingPasses)), freshMin: int(r.landerStallFreshMin, DEFAULTS.freshMin) };
}

/** How many passes in a row make `line` a stall: n, more for a line that says work is under way, never for a stopped build. */
export function limitFor(line, { n = DEFAULTS.n, workingPasses = DEFAULTS.workingPasses } = {}) {
  const l = str(line);
  if (STOPPED.some((re) => re.test(l))) return Infinity;
  return WORKING.some((re) => re.test(l)) ? Math.max(n, workingPasses) : n;
}

/**
 * The stall in one build's passes, or null. `passes` = [{ at, line, status, pr, head }], oldest first (as the lander
 * recorded them). A stall: the last `n` passes (or more) carry the same line with the same head sha, PR and status.
 * `after` (a time) leaves out every pass up to it: the re-arm after a row was cleared by hand.
 * → { line, passes, since, lastSeenAt, status, pr, head, limit }
 */
export function detectStall(passes, { n = DEFAULTS.n, workingPasses = DEFAULTS.workingPasses, after = '' } = {}) {
  const list = (Array.isArray(passes) ? passes : []).filter((p) => p && str(p.line) && (!after || str(p.at) > after));
  if (!list.length) return null;
  const last = list[list.length - 1];
  const same = (p) => str(p.line) === str(last.line) && str(p.status) === str(last.status) && str(p.pr) === str(last.pr) && str(p.head) === str(last.head);
  let k = list.length - 1;
  while (k > 0 && same(list[k - 1])) k -= 1;
  const count = list.length - k;
  const limit = limitFor(last.line, { n, workingPasses });
  if (count < limit) return null;
  return { line: str(last.line), passes: count, since: str(list[k].at, 40), lastSeenAt: str(last.at, 40), status: str(last.status, 60), pr: str(last.pr, 200), head: str(last.head, 80), limit };
}

/** detectStall for every build of { build: passes } → [{ build, …stall }]. */
export function detectStalls(byBuild, opts = {}) {
  const out = [];
  for (const [build, passes] of Object.entries(byBuild || {})) {
    const s = detectStall(passes, { ...opts, after: opts.after?.[build] || '' });
    if (s) out.push({ build, ...s });
  }
  return out;
}

const SUMMARY = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) (\S+) (\S*) (.*)$/;
/** The lander's summary lines in a piece of its log → [{ at, build, status, line }], oldest first. A tick with no build ("-") is no pass. */
export function parsePasses(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const m = SUMMARY.exec(raw);
    if (!m || m[2] === '-' || !BUILD_ID.test(m[2])) continue;
    const line = m[4].trim();
    if (line) out.push({ at: m[1], build: m[2], status: m[3], line: str(line) });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The lander's service record as one pass (no log on this host), or null. */
export function servicePass(svc) {
  if (!svc || !BUILD_ID.test(str(svc.build)) || !svc.at) return null;
  const line = `${str(svc.waiting)}${svc.error ? `${svc.waiting ? ' ' : ''}ERROR ${str(svc.error)}` : ''}`.trim();
  return line ? { at: str(svc.at, 40), build: svc.build, status: str(svc.status, 60), line: str(line) } : null;
}

/**
 * New passes into what is remembered. A pass seen for the first time takes the build's PR and head as they are now
 * (`facts[build]`); one already remembered keeps what it was seen with. → { build: [{ at, line, status, pr, head }] }
 */
export function mergePasses(memory, passes, facts = {}) {
  const out = {};
  for (const [b, list] of Object.entries(memory || {})) if (Array.isArray(list)) out[b] = list.slice(-KEEP);
  for (const p of passes || []) {
    const list = out[p.build] || (out[p.build] = []);
    if (list.length && str(list[list.length - 1].at) >= p.at) continue;
    const f = facts[p.build] || {};
    list.push({ at: p.at, line: p.line, status: p.status, pr: str(f.pr, 200), head: str(f.head, 80) });
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
  }
  return out;
}

/** The stored row, every field present. */
export function normRow(doc, build = '') {
  const d = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  const b = str(d.build, 200) || build;
  return { $axf: SCHEMA, id: b, build: b, line: str(d.line) || null, passes: int(d.passes, 0), since: str(d.since, 40) || null, lastSeenAt: str(d.lastSeenAt, 40) || null, state: d.state === 'stalled' ? 'stalled' : 'cleared', action: str(d.action, 300) || null, alertedAt: str(d.alertedAt, 40) || null, clearedBy: str(d.clearedBy, 80) || null, clearedAt: str(d.clearedAt, 40) || null };
}

/**
 * What to do with one build's row this pass (pure). `row` = the stored row or null, `stall` = detectStall's answer or
 * null. → { op: 'open' | 'follow' | 'clear' | 'none', row }
 *   open    a new stall (no row, or the row is cleared): act and alert
 *   follow  the same stall goes on: passes and lastSeenAt move, nothing is sent again
 *   clear   the row says stalled and the stall is gone
 */
export function decide(row, stall, { now = new Date().toISOString(), build = '' } = {}) {
  const cur = row ? normRow(row, build) : null;
  if (!stall) {
    if (cur?.state === 'stalled') return { op: 'clear', row: { ...cur, state: 'cleared', clearedBy: BY, clearedAt: now } };
    return { op: 'none', row: cur };
  }
  if (cur?.state === 'stalled' && cur.line === stall.line && cur.since === stall.since) {
    if (cur.passes === stall.passes && cur.lastSeenAt === stall.lastSeenAt) return { op: 'none', row: cur };
    return { op: 'follow', row: { ...cur, passes: stall.passes, lastSeenAt: stall.lastSeenAt } };
  }
  // the same line still repeating under a row that says stalled, with an older start trimmed out of memory: still that stall
  if (cur?.state === 'stalled' && cur.line === stall.line && str(cur.since) <= stall.since) return { op: 'follow', row: { ...cur, passes: Math.max(cur.passes, stall.passes), lastSeenAt: stall.lastSeenAt } };
  return { op: 'open', row: { $axf: SCHEMA, id: build, build, line: stall.line, passes: stall.passes, since: stall.since, lastSeenAt: stall.lastSeenAt, state: 'stalled', action: null, alertedAt: null, clearedBy: null, clearedAt: null } };
}

/** The alert for a stall (axf.notify@1; the type is watchdog.lander-stall in the orchestrator's notify.json). */
export function alertFor(row, { title = '', action = '' } = {}) {
  const since = row.since ? new Date(row.since).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  return {
    source: BY, key: `watchdog:lander-stall:${row.build}:${row.since || ''}`, severity: 'error',
    title: `Lander is stuck on ${title || row.build}`,
    body: `The lander said the same thing ${row.passes} passes in a row${since ? `, since ${since} ET` : ''}, and nothing about the build changed (same head, same PR, same status):\n"${str(row.line, 400)}"\nWhile it holds the active place no other build can start.\nDone: ${action || 'nothing yet'}.\nIf it stays stuck: \`node framework/cli/lander-stall.mjs status ${row.build}\` shows it, \`node deploy/lander/run.mjs tick --only ${row.build}\` runs one lander pass by hand, and clearing the stall (the console's Lander stall panel, or \`lander-stall.mjs clear ${row.build}\`) re-arms this alert.`,
    link: 'build-orchestrator.focus:watchdog', meta: { build: row.build, line: str(row.line, 400), passes: row.passes, since: row.since },
  };
}

// ------------------------------------------------------------------ IO

const readPlain = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
function writePlain(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v)}\n`); renameSync(t, f); } // axf-data: not data (the watchdog's host-local memory of lander passes; the stall rows go through data-files)
function tail(file, bytes = 262144) {
  try {
    const st = statSync(file); const n = Math.min(bytes, st.size); const buf = Buffer.alloc(n);
    const fd = openSync(file, 'r'); try { readSync(fd, buf, 0, n, st.size - n); } finally { closeSync(fd); }
    return buf.toString('utf8');
  } catch { return null; }
}

export const logFile = (env = process.env) => env.AXF_LANDER_LOG || '/var/log/axf-lander.log';
export const landerDir = (env = process.env) => env.AXF_LANDER_DIR || join(env.AXF_CONSOLE_ROOT || '/opt/axf', '.axf-console', 'lander');
/** The rows' folder: the data-store namespace `lander/stalls` (framework/schemas/data-store-paths.json). */
export function stallsDir(env = process.env) {
  if (env.AXF_LANDER_STALLS_DIR) return resolve(env.AXF_LANDER_STALLS_DIR);
  return join(DF.roots(env).projects, 'amberx-axf', '_data', ...NAMESPACE.split('/'));
}
export const rowFile = (build, env = process.env) => join(stallsDir(env), `${build}.json`);
export async function readRow(build, env = process.env) { const d = await DF.readJson(rowFile(build, env), null); return d ? normRow(d, build) : null; }
export async function writeRow(row, env = process.env) { await DF.writeJson(rowFile(row.build, env), normRow(row, row.build), 1); return row; }

/** The lander's recent passes: its log tail, else its service record. */
export function readPasses(env = process.env) {
  const t = tail(logFile(env));
  if (t !== null) return parsePasses(t);
  const p = servicePass(readPlain(join(landerDir(env), 'service.json'), null));
  return p ? [p] : [];
}

/** The head of a build's landing branch: the local remote ref (the lander fetches it every pass), then the landing record. */
export function headOf(b, env = process.env) {
  const l = b?.landing || {};
  const rec = str(l.mainPull?.head || l.green?.head || l.rules?.head || l.ciKick?.head || l.reruns?.head || '', 80);
  const br = str(b?.branch, 200);
  if (br && /^[A-Za-z0-9._/-]+$/.test(br) && env.AXF_LANDER_STALL_NO_GIT !== '1') {
    const r = spawnSync('git', ['-C', env.AXF_LAND_REPO || REPO, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${br}`], { encoding: 'utf8', timeout: 10000 });
    if (!r.error && r.status === 0 && r.stdout.trim()) return r.stdout.trim().slice(0, 80);
  }
  return rec;
}

/**
 * What the rule sees: every active build's passes and its stall (if any), nothing changed.
 * → { settings, memory (to save), builds: [{ build, title, stall, row, d }] }
 */
export async function scan({ env = process.env, store, now = Date.now(), dir, settings } = {}) {
  const S = settings || normSettings(readPlain(join(dir, 'settings.json'), {}) ?? {});
  const active = new Map((store?.builds ?? []).filter((b) => b && !b.deleted && BUILD_ID.test(str(b.id)) && !DONE.has(b.status)).map((b) => [b.id, b]));
  const passes = readPasses(env).filter((p) => active.has(p.build));
  const facts = {};
  for (const id of new Set(passes.map((p) => p.build))) { const b = active.get(id); facts[id] = { pr: str(b.pr, 200), head: headOf(b, env) }; }
  const mem = readPlain(join(dir, 'lander-stall.json'), {})?.passes ?? {};
  // only builds still active are remembered
  const memory = mergePasses(Object.fromEntries(Object.entries(mem).filter(([b]) => active.has(b))), passes, facts);
  const at = new Date(now).toISOString();
  const builds = [];
  for (const [id, list] of Object.entries(memory)) {
    const row = await readRow(id, env);
    const last = list[list.length - 1];
    const fresh = last && now - Date.parse(last.at) <= S.freshMin * 60000;
    const after = row?.state === 'cleared' && row.clearedBy !== BY ? str(row.clearedAt, 40) : '';
    const stall = fresh ? detectStall(list, { n: S.n, workingPasses: S.workingPasses, after }) : null;
    // a build the lander stopped talking about keeps its row as it is: no new pass says it moved
    const d = !fresh && row?.state === 'stalled' ? { op: 'none', row } : decide(row, stall, { now: at, build: id });
    builds.push({ build: id, title: str(active.get(id).title, 120), stall, row, d });
  }
  // a row that says stalled for a build that is finished (landed, archived, gone): cleared
  for (const name of DF.listSync(stallsDir(env)).filter((x) => x.endsWith('.json'))) {
    const id = name.slice(0, -5);
    if (!BUILD_ID.test(id) || memory[id]) continue;
    const row = await readRow(id, env);
    if (row?.state === 'stalled' && !active.has(id)) builds.push({ build: id, title: '', stall: null, row, d: decide(row, null, { now: at, build: id }) });
  }
  return { settings: S, memory, builds };
}

/**
 * The runner: one call per watchdog pass (layer2.mjs run). → the watchdog's action lines [{ build, action, note }].
 * `nudge(build, env, { lander: true })` and `sendAlert(alert, env)` are layer 2's own; `api` is its builds store.
 */
export async function pass({ env = process.env, api, now = Date.now(), dir, nudge, sendAlert } = {}) {
  // a test store with no lander log named has no lander: the host's real log is not its history
  if (env.AXF_WATCHDOG2_STORE && !env.AXF_LANDER_LOG && !env.AXF_LANDER_DIR) return [];
  const S = normSettings(readPlain(join(dir, 'settings.json'), {}) ?? {});
  if (!S.enabled) return [];
  const { memory, builds } = await scan({ env, store: api.loadStore(), now, dir, settings: S });
  const actions = []; const notes = [];
  const at = new Date(now).toISOString();
  for (const { build, title, d } of builds) {
    if (d.op === 'none') continue;
    if (d.op === 'follow') { await writeRow(d.row, env); continue; }
    if (d.op === 'clear') {
      await writeRow(d.row, env);
      const note = `Watchdog: the lander moved on for ${build}: its stall ("${str(d.row.line, 160)}", ${d.row.passes} passes) is cleared.`;
      actions.push({ build, action: 'lander-stall-cleared', note }); notes.push({ build, note });
      continue;
    }
    // a new stall: the row first (so the stall is on record whatever the action does), then the action, then the phone
    const row = await writeRow(d.row, env);
    const r = typeof nudge === 'function' ? nudge(build, env, { lander: true }) : null;
    row.action = !r ? 'alert-only' : r.dry ? 'lander-tick (dry run)' : r.ok ? 'lander-tick: one lander pass was run for the build (main fetched again, merged when it is behind)' : `lander-tick-failed: the lander pass exited ${r.code ?? '?'}${r.err ? ` (${str(r.err, 160).trim()})` : ''}`;
    const sent = typeof sendAlert === 'function' ? sendAlert(alertFor(row, { title, action: row.action }), env) : false;
    if (sent) row.alertedAt = at;
    await writeRow(row, env);
    const note = `Watchdog: the lander is stalled on ${build}: "${str(row.line, 200)}" ${row.passes} passes in a row since ${row.since}, no change of head, PR or status. ${row.action}.${sent ? ' Phone alerted.' : ' The phone alert could not be sent.'}`;
    actions.push({ build, action: 'lander-stall', note, ok: !r || r.ok }); notes.push({ build, note });
  }
  if (notes.length) {
    try { api.withStore((store) => { for (const n of notes) { const b = (store.builds ?? []).find((x) => x.id === n.build); if (b) b.notes = [...(b.notes ?? []), { text: n.note, at, by: BY }]; } return store; }, { by: BY, action: 'watchdog-lander-stall' }); } catch { /* the action log and the row keep it */ }
  }
  writePlain(join(dir, 'lander-stall.json'), { $axf: SCHEMA, at, passes: memory });
  return actions;
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'scan'; const json = argv.includes('--json');
  if (cmd !== 'scan') { console.error('usage: lander-stall.mjs scan [--json]'); process.exitCode = 2; return; }
  const L2 = await import('./layer2.mjs');
  const store = (await import('../../framework/cli/builds-store.mjs')).loadStore();
  const r = await scan({ store, dir: L2.dirOf() });
  const rows = r.builds.map(({ build, stall, row, d }) => ({ build, op: d.op, stall, row }));
  if (json) return console.log(JSON.stringify({ settings: r.settings, builds: rows }, null, 1));
  const lines = rows.filter((x) => x.stall || x.row?.state === 'stalled').map((x) => `${x.build}: ${x.stall ? `stalled, ${x.stall.passes} passes since ${x.stall.since}` : 'moved on'} (${x.d?.op ?? x.op}) "${str((x.stall || x.row).line, 160)}"`);
  console.log(lines.length ? lines.join('\n') : `no lander stall (${rows.length} build(s) with recent passes, ${r.settings.n} passes in a row make one)`);
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main().catch((e) => { console.error(`lander-stall: ${e.message || e}`); process.exitCode = 1; });
