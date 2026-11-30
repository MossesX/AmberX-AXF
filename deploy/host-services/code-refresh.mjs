#!/usr/bin/env node
/**
 * code-refresh — the post-pull hook of the host services (host-service@1, framework/spec/HOST-SERVICES.md → "New code
 * after a pull"). A host daemon (axf-hostd.mjs + its worker) loads its code once, when it starts; a pull of main into
 * the checkout changes the files, not the process. On Nov 29 2026 seven daemons ran code from the day before for 28
 * hours, so two fixes that were on main were not running. This hook closes that gap:
 *
 *   node deploy/host-services/code-refresh.mjs status [--json] [--write]   every daemon: the commit it started on, HEAD,
 *                                                                          which of its own files changed in between
 *   node deploy/host-services/code-refresh.mjs run [--from <who>] [--detach] [--dry-run] [--json] [--wait-busy <sec>]
 *                                                                          restart the daemons whose own files changed
 *   node deploy/host-services/code-refresh.mjs pull [--from <who>] [--detach]
 *                                                                          main just moved (a merge): run the host's own
 *                                                                          update now (the script cron runs every 5
 *                                                                          minutes, under its lock), then `run`
 *
 * Everything that moves the checkout or puts code on main calls it: the update cron and the installers
 * (deploy/install-console.sh, deploy/install-data.sh) and the builds-live pull (axf-task builds-live-pull / -sync)
 * call `run`; the lander after a merge and the Pipeline Autofixer after its own merge call `pull`; the systems check
 * runner calls `run` on every pass that finds a stale daemon, and from its Auto fix. It never fails its caller: every
 * problem is a line in the result, exit 0. A checkout the host services do not run from (a build worktree, a test
 * clone) is left alone: `run` and `pull` do nothing there.
 *
 * Rules:
 *   - Only a daemon whose own code changed is restarted. Its code is axf-hostd.mjs, its worker and everything those
 *     import (followed through the files at HEAD), plus its manifest. A commit that touches none of them (a builds
 *     status commit, a web change) leaves the daemon alone, however far HEAD moved.
 *   - One at a time: the next restart starts only after the last daemon is active again and reports its new commit.
 *     A daemon that does not come back ends the pass; nothing else is taken down while one is not answering.
 *   - Never two refreshes at once (a lock file); a second caller leaves a mark and the running one does one more pass.
 *   - A daemon in the middle of a job (a tick, an action: GET /v1/running → busy) is waited for (--wait-busy, default
 *     90 s) and then skipped; the next call takes it. host-api goes last, so the console keeps its view of the others.
 *   - Ticks (timer or cron started) are not in the list: every run is a new process, already on the checkout's code.
 *
 * Writes <data>/host-services/code.json (host-code@1: what the host API and the systems check show per service) and
 * one line per restart in <data>/host-services/history.jsonl. --detach hands the run to a transient systemd unit
 * (systemd-run), so a caller that lives inside a service being restarted (the builds-live pull) is not cut off.
 *
 * Env: AXF_HOST_ROOT (checkout), AXF_HOST_DATA (data folder; default: the shared one named in /etc/axf-host/env, else
 * <root>/_data), AXF_HOST_SOCKET_DIR, AXF_HOST_SYSTEMCTL (tests), AXF_CODE_REFRESH=off (skip everything),
 * AXF_UPDATE_SCRIPT / AXF_UPDATE_LOCK (`pull`: default /usr/local/bin/axf-console-update, /run/axf-console-update.lock).
 */
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendJsonlSync, writeJsonSync } from '../../framework/core/data-files.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
export const FRAME = 'host-code@1';
export const LIMITS = Object.freeze({ changedShown: 20, waitBusySec: 90, backSec: 45, passes: 3, lockStaleMs: 15 * 60e3 });
const SHA = /^[0-9a-f]{40,64}$/;
const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (c) => (c ? String(c).slice(0, 9) : 'unknown');

// ------------------------------------------------------------------ pure: whose code is it

const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"\n]+)\1/g;

/**
 * Every file a process started on `entries` (repo-relative) loads: the entries and what they import, followed through
 * relative specifiers (static, side-effect and literal dynamic imports). `read(rel)` returns a file's text or null.
 * Pure. A specifier that leaves the checkout or names a missing file is dropped.
 */
export function codeFiles(entries, read) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const rel = queue.pop();
    if (!rel || seen.has(rel) || rel.startsWith('..')) continue;
    const text = read(rel);
    if (text === null || text === undefined) continue;
    seen.add(rel);
    if (!/\.(mjs|js|cjs)$/.test(rel)) continue;
    for (const m of text.matchAll(IMPORT_RE)) queue.push(join(dirname(rel), m[2]).split(sep).join('/'));
  }
  return seen;
}

/** The daemons this hook looks after: host-service manifests axf-hostd runs as a long-lived process. */
export const isRefreshable = (m) => m.kind === 'daemon' && !m.adopted && !m.cron;

/** The entry files and the extra paths (manifests) that are one daemon's own code. `hostApiId` reads every manifest. */
export function ownCode(m, { hostApiId = 'host-api' } = {}) {
  const entries = ['deploy/host-services/axf-hostd.mjs'];
  if (m.id !== hostApiId && m.runner && /\.(mjs|js)$/.test(m.runner)) entries.push(m.runner);
  const isManifest = m.id === hostApiId
    ? (f) => /^deploy\/host-services\/services\/[^/]+\.json$/.test(f) || /^deploy\/[^/]+\/host-service\.json$/.test(f)
    : (f) => f === `deploy/host-services/services/${m.id}.json`;
  return { entries, isManifest };
}

/**
 * Is one daemon on old code? `run` = { commit, startedAt } it reported ('' when it reported none), `head` the
 * checkout's commit, `changed` the files that differ between the two (null: git could not compare them), `files` its
 * code set, `isManifest` its manifest test. Pure.
 */
export function verdict({ run, head, changed, files, isManifest = () => false, behind = 0 }) {
  const commit = run?.commit || '';
  const base = { commit, startedAt: run?.startedAt || null, head, behind: 0, changed: [], changedCount: 0, stale: false, why: '' };
  if (!head) return { ...base, why: 'the checkout has no HEAD to compare with' };
  if (!SHA.test(commit)) return { ...base, stale: true, why: 'it does not report the commit it started on (started before code-refresh existed)' };
  if (commit === head) return { ...base, why: 'on HEAD' };
  if (!Array.isArray(changed)) return { ...base, stale: true, why: `its start commit ${short(commit)} is not in the checkout, so nothing says its code is current` };
  const own = changed.filter((f) => files.has(f) || isManifest(f)).sort();
  return {
    ...base, behind, changed: own.slice(0, LIMITS.changedShown), changedCount: own.length, stale: own.length > 0,
    why: own.length ? `${own.length} of its own file(s) changed since ${short(commit)}` : `${behind || 'some'} commit(s) behind HEAD, none touching its code`,
  };
}

/** Restart order: workers by id, the host API last (the console sees the others through it). Pure. */
export function restartOrder(ids, hostApiId = 'host-api') {
  return [...ids].sort((a, b) => (a === hostApiId) - (b === hostApiId) || a.localeCompare(b));
}

// ------------------------------------------------------------------ the host: git, systemd, sockets

function sharedData(root) {
  if (process.env.AXF_HOST_DATA) return resolve(process.env.AXF_HOST_DATA);
  let p = process.env.AXHUB_PROJECTS_DIR || '';
  if (!p) { try { p = /^AXHUB_PROJECTS_DIR=(.+)$/m.exec(readFileSync('/etc/axf-host/env', 'utf8'))?.[1]?.trim() || ''; } catch { /* not installed */ } }
  const shared = p ? join(p, 'amberx-axf', '_data') : '';
  return shared && existsSync(shared) ? shared : join(root, '_data');
}

function exec(file, args, timeoutMs = 60000) {
  return new Promise((res) => execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => res({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() })));
}

/** The real host behind `refresh` and `status`; tests pass their own. */
export async function hostIo({ root = resolve(process.env.AXF_HOST_ROOT || join(HERE, '../..')) } = {}) {
  const data = sharedData(root);
  process.env.AXF_HOST_ROOT = root; process.env.AXF_HOST_DATA = data; // axf-hostd reads both when it is imported
  const D = await import('./axf-hostd.mjs');
  const H = await import('../../framework/core/host-services.mjs');
  const systemctl = process.env.AXF_HOST_SYSTEMCTL || '/usr/bin/systemctl';
  const git = (...a) => exec('git', ['-C', root, ...a]);
  const socketOf = (m) => (process.env.AXF_HOST_SOCKET_DIR ? join(D.SOCKET_DIR, m.id === H.DEFAULTS.hostApiId ? 'api.sock' : `${m.id}.sock`) : m.socket);
  return {
    root, data, hostApiId: H.DEFAULTS.hostApiId,
    stateDir: join(data, H.DEFAULTS.stateDir.replace(/^_data\//, '')),
    manifests: () => D.loadManifests(root).manifests.filter(isRefreshable),
    read: (rel) => { try { return statSync(join(root, rel)).isFile() ? readFileSync(join(root, rel), 'utf8') : null; } catch { return null; } },
    head: async () => { const r = await git('rev-parse', 'HEAD'); return r.ok && SHA.test(r.out) ? r.out : D.headCommit(root); },
    changed: async (from, to) => { const r = await git('diff', '--name-only', from, to, '--'); return r.ok ? r.out.split('\n').filter(Boolean) : null; },
    behind: async (from, to) => { const r = await git('rev-list', '--count', `${from}..${to}`); return r.ok ? Number(r.out) || 0 : 0; },
    active: async (m) => { const r = await exec(systemctl, ['show', m.unit, '-p', 'ActiveState'], 10000); return /^ActiveState=(active|reloading)$/m.test(r.out); },
    /** What the daemon says it runs: its socket first (live `busy`), else its last heartbeat. */
    running: async (m) => {
      const r = await D.callSocket(socketOf(m), 'GET', '/v1/running', undefined, 4000);
      if (!r.error && r.status === 200 && r.body && typeof r.body === 'object') return { commit: String(r.body.commit || ''), startedAt: r.body.startedAt || null, pid: Number(r.body.pid) || 0, busy: Array.isArray(r.body.busy) ? r.body.busy : [], live: true };
      const hb = D.readJson(D.dataPath(`${m.dataDir}/heartbeat.json`), null) || {};
      return { commit: String(hb.commit || ''), startedAt: hb.startedAt || null, pid: Number(hb.pid) || 0, busy: Array.isArray(hb.busy) ? hb.busy : [], live: false };
    },
    /** Do the installed units run from this checkout? (A stubbed systemctl is a test: yes.) */
    serves: async () => {
      if (process.env.AXF_HOST_SYSTEMCTL) return true;
      const r = await exec(systemctl, ['show', `axf-${H.DEFAULTS.hostApiId}.service`, '-p', 'WorkingDirectory', '--value'], 10000);
      return r.ok && !!r.out && resolve(r.out.replace(/^[-!]+/, '')) === root;
    },
    restart: async (m) => { const r = await exec(systemctl, ['restart', m.unit], 120000); return { ok: r.ok, error: r.ok ? '' : r.err.slice(-300) }; },
    sleep, now: nowIso,
    log: (line) => console.error(`[code-refresh] ${line}`),
  };
}

// ------------------------------------------------------------------ status and refresh

/** One row per daemon: what it runs, what HEAD is, whether its own code changed. Reads only. */
export async function status(io) {
  const head = await io.head();
  const diffs = new Map();
  const rows = [];
  for (const m of io.manifests()) {
    const active = await io.active(m);
    const run = active ? await io.running(m) : { commit: '', startedAt: null, pid: 0, busy: [] };
    if (!active) { rows.push({ id: m.id, unit: m.unit, active: false, commit: '', startedAt: null, head, behind: 0, changed: [], changedCount: 0, stale: false, busy: [], why: 'the unit is not running (mode container, or stopped)' }); continue; }
    let changed = [], behind = 0;
    if (SHA.test(run.commit) && run.commit !== head && head) {
      if (!diffs.has(run.commit)) diffs.set(run.commit, { changed: await io.changed(run.commit, head), behind: await io.behind(run.commit, head) });
      ({ changed, behind } = diffs.get(run.commit));
    }
    const { entries, isManifest } = ownCode(m, { hostApiId: io.hostApiId });
    rows.push({ id: m.id, unit: m.unit, active: true, pid: run.pid, busy: run.busy, ...verdict({ run, head, changed, behind, files: codeFiles(entries, io.read), isManifest }) });
  }
  return { $axf: FRAME, at: io.now(), head, services: rows };
}

/** One plain line per daemon (the CLI, the installer log, the systems check). */
export function lines(st) {
  return st.services.map((s) => `${s.id}: ${!s.active ? 'not running' : s.stale ? `STALE, runs ${short(s.commit)}${s.startedAt ? ` since ${s.startedAt}` : ''}: ${s.why}${s.changed.length ? ` (${s.changed.slice(0, 3).join(', ')}${s.changedCount > 3 ? ` +${s.changedCount - 3}` : ''})` : ''}` : `current, runs ${short(s.commit)} (${s.why})`}${s.action ? ` → ${s.action}${s.note ? `: ${s.note}` : ''}` : ''}`);
}

/** The file the host API and the systems check read: the rows keyed by id, plus the last pass. */
export function codeRecord(st, last = null) {
  return { $axf: FRAME, at: st.at, head: st.head, services: Object.fromEntries(st.services.map((s) => [s.id, s])), ...(last ? { last } : {}) };
}

/**
 * One pass: restart every stale daemon, one at a time, in `restartOrder`. Returns the status rows with `action`
 * (restarted | skipped | failed | would-restart) and `note` on the ones it touched.
 */
export async function refresh(io, { dryRun = false, waitBusySec = LIMITS.waitBusySec, backSec = LIMITS.backSec, from = '' } = {}) {
  const before = await status(io);
  const byId = new Map(before.services.map((s) => [s.id, s]));
  const ms = new Map(io.manifests().map((m) => [m.id, m]));
  const out = { ...before, from, restarted: [], skipped: [], failed: [] };
  for (const id of restartOrder(before.services.filter((s) => s.stale).map((s) => s.id), io.hostApiId)) {
    const m = ms.get(id); const row = byId.get(id);
    if (dryRun) { row.action = 'would-restart'; continue; }
    // mid-job: wait for the tick or action to end, then give up for this call (the next one takes it)
    let run = await io.running(m);
    for (let waited = 0; run.busy.length && waited < waitBusySec; waited += 2) { await io.sleep(2000); run = await io.running(m); }
    if (run.busy.length) { row.action = 'skipped'; row.note = `mid-job (${run.busy.map((b) => `${b.what} since ${b.since}`).join(', ')}): left running, taken on the next call`; out.skipped.push(id); io.log(`${id}: ${row.note}`); continue; }
    if (run.commit && run.commit !== row.commit) { row.action = 'skipped'; row.note = `already restarted (now on ${short(run.commit)})`; continue; }
    io.log(`${id}: restarting ${m.unit} (${row.why})`);
    const r = await io.restart(m);
    let back = null;
    if (r.ok) for (let waited = 0; waited < backSec; waited += 1) {
      await io.sleep(1000);
      if (!(await io.active(m))) continue;
      const now = await io.running(m);
      if (now.live && now.commit && (now.pid !== run.pid || now.commit !== row.commit)) { back = now; break; }
    }
    if (!back) {
      row.action = 'failed'; row.note = r.ok ? `${m.unit} did not answer with a new commit within ${backSec} s of the restart` : `systemctl restart ${m.unit}: ${r.error}`;
      out.failed.push(id); io.log(`${id}: ${row.note}; the pass ends here, nothing else is restarted while it is not answering`);
      break;
    }
    Object.assign(row, { action: 'restarted', note: `${short(row.commit)} → ${short(back.commit)}`, was: row.commit, commit: back.commit, startedAt: back.startedAt, pid: back.pid, stale: false, behind: 0, changed: [], changedCount: 0, why: 'restarted on new code' });
    out.restarted.push(id); io.log(`${id}: back on ${short(back.commit)}`);
  }
  return out;
}

// ------------------------------------------------------------------ lock, files, CLI

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

/** The one-refresh-at-a-time lock. Returns a release function, or null when another refresh holds it (a mark is left). */
export function takeLock(file) {
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < 2; i += 1) {
    // axf-data: not data (a host-local lock file: held for one refresh, then deleted)
    try { writeFileSync(file, JSON.stringify({ pid: process.pid, at: nowIso() }), { flag: 'wx' }); return () => { try { unlinkSync(file); } catch { /* gone */ } }; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let held = null; try { held = JSON.parse(readFileSync(file, 'utf8')); } catch { /* being written */ }
      const stale = !held ? Date.now() - statSync(file).mtimeMs > 5000 : !pidAlive(held.pid) || Date.now() - Date.parse(held.at) > LIMITS.lockStaleMs;
      if (!stale) { try { writeFileSync(`${file}.again`, nowIso()); } catch { /* the next call covers it */ } return null; }
      try { unlinkSync(file); } catch { /* raced */ }
    }
  }
  return null;
}

function save(io, st, last) {
  mkdirSync(io.stateDir, { recursive: true });
  const file = join(io.stateDir, 'code.json');
  // Through the data layer, as axf-hostd.mjs writes its state: an unmapped path is a plain local file (atomic write).
  writeJsonSync(file, codeRecord(st, last), 1);
  try { chmodSync(file, 0o664); } catch { /* not ours */ }
}

/** `run`: the lock, up to LIMITS.passes passes (one more whenever another caller left a mark), the record. */
export async function runLocked(io, opts = {}) {
  const lock = join(io.stateDir, 'code-refresh.lock');
  const release = takeLock(lock);
  if (!release) return { ok: true, locked: true, message: 'another code refresh is running: it does one more pass for this call' };
  try {
    let out;
    for (let pass = 0; pass < LIMITS.passes; pass += 1) {
      try { unlinkSync(`${lock}.again`); } catch { /* no mark */ }
      out = await refresh(io, opts);
      if (opts.dryRun || out.failed.length || !existsSync(`${lock}.again`)) break;
    }
    if (!opts.dryRun) {
      const last = { at: io.now(), from: opts.from || '', restarted: out.restarted, skipped: out.skipped, failed: out.failed };
      try { save(io, out, last); } catch (e) { io.log(`code.json not written: ${e.message}`); }
      for (const s of out.services.filter((x) => x.action === 'restarted' || x.action === 'failed')) {
        try { appendJsonlSync(join(io.stateDir, 'history.jsonl'), { at: last.at, service: s.id, kind: 'code-refresh', verb: 'restart', ok: s.action === 'restarted', from: s.was || s.commit, to: out.head, by: `code-refresh:${opts.from || 'cli'}`, note: s.note }); } catch { /* the journal has it */ }
      }
    }
    return { ok: !out.failed.length, ...out };
  } finally { release(); }
}

/** Hand the run to a transient systemd unit, so it outlives a caller inside a service it restarts. False: run it here. */
function detach(cmd, args) {
  if (!existsSync('/run/systemd/system') || process.env.AXF_CODE_REFRESH_INLINE === '1' || (typeof process.getuid === 'function' && process.getuid() !== 0)) return false;
  const env = ['AXF_HOST_ROOT', 'AXF_HOST_DATA', 'AXF_HOST_SOCKET_DIR', 'AXHUB_PROJECTS_DIR'].filter((k) => process.env[k]).map((k) => `--setenv=${k}=${process.env[k]}`);
  const r = spawnSync('systemd-run', ['--quiet', '--collect', '--no-block', `--unit=axf-code-refresh-${process.pid}-${Date.now() % 100000}`, '--description=AXF host services: restart daemons on new code', '--setenv=PATH=/usr/local/bin:/usr/bin:/bin', ...env, process.execPath, SELF, cmd, ...args.filter((a) => a !== '--detach')], { encoding: 'utf8', timeout: 15000 });
  return r.status === 0;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (n) => rest.includes(n);
  const val = (n, d = '') => { const i = rest.indexOf(n); return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1] : d; };
  if (!['status', 'run', 'pull'].includes(cmd)) { console.error('usage: code-refresh.mjs status [--json] [--write] | run [--from <who>] [--detach] [--dry-run] [--json] [--wait-busy <sec>] | pull [--from <who>] [--detach]'); process.exit(2); }
  if (process.env.AXF_CODE_REFRESH === 'off') { console.log(flag('--json') ? JSON.stringify({ ok: true, off: true }) : 'code refresh is off (AXF_CODE_REFRESH=off)'); return; }
  const io = await hostIo();
  const say = (o, line) => console.log(flag('--json') ? JSON.stringify(o) : line);
  if (cmd !== 'status' && !(await io.serves())) return say({ ok: true, skipped: 'not-the-service-checkout' }, `the host services do not run from ${io.root}: nothing to refresh`);
  if (cmd !== 'status' && flag('--detach') && detach(cmd, rest)) return say({ ok: true, detached: true }, `code refresh started in its own unit (result in ${join(io.stateDir, 'code.json')})`);
  if (cmd === 'pull') {
    // the same script, under the same lock, that cron runs every 5 minutes: pull main, rebuild the console when its
    // code changed, refresh the daemons. Held by a run in progress: that run is the pull.
    const script = process.env.AXF_UPDATE_SCRIPT || '/usr/local/bin/axf-console-update';
    if (existsSync(script)) {
      const r = spawnSync('flock', ['-n', process.env.AXF_UPDATE_LOCK || '/run/axf-console-update.lock', script], { stdio: 'ignore', timeout: 45 * 60e3 });
      io.log(`pull (${val('--from') || 'cli'}): ${script} ${r.status === 0 ? 'ran' : r.status === 1 ? 'is already running or failed (see its log)' : `exit ${r.status}`}`);
    } else io.log(`pull (${val('--from') || 'cli'}): no ${script} on this host, refreshing against the checkout as it is`);
  }
  if (cmd === 'status') {
    const st = await status(io);
    if (flag('--write')) {
      let last = null; try { last = JSON.parse(readFileSync(join(io.stateDir, 'code.json'), 'utf8')).last || null; } catch { /* first record */ }
      try { save(io, st, last); } catch (e) { io.log(`code.json not written: ${e.message}`); }
    }
    console.log(flag('--json') ? JSON.stringify(st) : [`HEAD ${short(st.head)} (${relative(process.cwd(), io.root) || '.'})`, ...lines(st)].join('\n'));
    return;
  }
  const out = await runLocked(io, { dryRun: flag('--dry-run'), from: val('--from'), waitBusySec: Number(val('--wait-busy', String(LIMITS.waitBusySec))) });
  if (flag('--json')) console.log(JSON.stringify(out));
  else if (out.locked) console.log(out.message);
  else console.log([`HEAD ${short(out.head)}: ${out.restarted.length} restarted, ${out.skipped.length} skipped, ${out.failed.length} failed`, ...lines(out)].join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error(`[code-refresh] ${e?.stack || e}`); process.exit(0); });
