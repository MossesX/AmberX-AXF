#!/usr/bin/env node
/**
 * The guard (expected-state-guard@1): keeps the expected-state watchdog running and watches the server. Runs every
 * 2 minutes from axf-expected-state-guard.timer (deploy/expected-state/install.sh); decisions in server-core.mjs.
 *
 *   node deploy/expected-state/guard.mjs run [--dry-run] [--json]   one guard run
 *   node deploy/expected-state/guard.mjs status [--json]           the last run and what is down
 *   node deploy/expected-state/guard.mjs log [--limit n] [--json]   the runs that did or found something, newest first
 *   node deploy/expected-state/guard.mjs api status|log            the console route's door (one JSON answer)
 *
 * One run: sends what the outbox holds when the console is up (alerts held while it was away), then
 *   - the watchdog: its timer and path units active (else re-enabled), a pass within 2 × interval + 5 min (else one is
 *     started); "watchdog down" and "watchdog back up" each go to the phone once
 *   - the server (setting serverWatch): disk over diskPct → Docker build cache, finished build folders older than
 *     3 days, backups beyond the newest 3 and older than 7 days, in that order (setting cleanup); load over
 *     cores × loadFactor → stops only leftovers of builds not on the expected-state list, reports the rest; the
 *     console not answering twice in a row → `docker restart`; each with a phone alert, and one when it is back
 * Files beside the expected-state file: guard-state.json (the last run, what is down since when), guard.jsonl.
 * Env: AXF_BUILDS_DIR (/root/axf-builds), AXF_BACKUP_DIRS (/root/backups, colon separated), AXF_PIPELINE_CONSOLE
 * (container, axf-console), AXF_ROOT (/opt/axf). Tests: AXF_GUARD_FACTS (a facts file instead of the host),
 * AXF_EXPECTED_STATE_ACT_LOG (actions to a file instead of the host), AXF_WATCHDOG_NOTIFY_LOG.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as G from './server-core.mjs';
import * as S from './expected-state.mjs';
import * as WD from './watchdog.mjs';

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, ...opts });
const nowIso = (env) => (Date.parse(env.AXF_EXPECTED_STATE_NOW || '') ? new Date(env.AXF_EXPECTED_STATE_NOW).toISOString() : new Date().toISOString());
const gb = (s) => { const m = /([\d.]+)\s*([KMGT]?)B/i.exec(String(s)); if (!m) return 0; return Number(m[1]) * ({ K: 1e-6, M: 1e-3, G: 1, T: 1e3 }[m[2].toUpperCase()] ?? 1e-9); };
const round = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- facts (every host read in one place)

function newest(path) {
  let t = 0;
  try { t = statSync(path).mtimeMs; for (const n of readdirSync(path).slice(0, 200)) { try { t = Math.max(t, statSync(join(path, n)).mtimeMs); } catch { /* gone */ } } } catch { /* gone */ }
  return t;
}

function procCwds() {
  const out = [];
  try { for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) { try { out.push(readlinkSync(`/proc/${p}/cwd`)); } catch { /* not ours to read */ } } } catch { /* no /proc */ }
  return out;
}

export async function facts(env = process.env, dir = S.storeDir(env)) {
  const at = nowIso(env);
  if (env.AXF_GUARD_FACTS) return { at, ...readJson(env.AXF_GUARD_FACTS, {}) };
  const unit = (u) => { const r = sh('systemctl', ['is-active', u]); return r.error ? undefined : (r.stdout.trim() || 'unknown'); };
  const last = readJson(WD.wfiles(dir).last, null);
  const f = { at, watchdog: { timer: unit('axf-expected-state-watchdog.timer'), path: unit('axf-expected-state-watchdog.path'), lastAt: last?.at || '' } };
  f.disk = [];
  const df = sh('df', ['-P', '-BG', '/', '/projects', '/root']);
  const seen = new Set();
  for (const l of df.stdout?.split('\n').slice(1) ?? []) { const c = l.trim().split(/\s+/); if (c.length < 6 || seen.has(c[5])) continue; seen.add(c[5]); f.disk.push({ mount: c[5], usePct: Number(c[4].replace('%', '')), availGb: Number(c[3].replace('G', '')) }); }
  try { f.load = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).map(Number); } catch { f.load = []; }
  f.cores = cpus().length;
  const ps = sh('ps', ['-eo', 'pid=,pcpu=,etimes=,args=', '--sort=-pcpu']);
  f.top = (ps.stdout ?? '').split('\n').filter(Boolean).slice(0, 15).map((l) => { const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(l); if (!m) return null; let cwd = ''; try { cwd = readlinkSync(`/proc/${m[1]}/cwd`); } catch { /* gone */ } return { pid: Number(m[1]), cpu: Number(m[2]), ageSec: Number(m[3]), args: m[4].slice(0, 300), cwd }; }).filter(Boolean);
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  const probe = sh('docker', ['exec', name, 'sh', '-c', `curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/health`]);
  const code = (probe.stdout ?? '').trim();
  f.console = name === 'off' ? {} : { up: !probe.error && /^[23]\d\d$/.test(code), why: probe.error ? String(probe.error.message) : code ? `HTTP ${code}` : (probe.stderr ?? '').trim().slice(0, 200) || 'no answer' };
  const dfd = sh('docker', ['system', 'df', '--format', '{{.Type}}\t{{.Reclaimable}}']);
  f.dockerCacheGb = round(gb((dfd.stdout ?? '').split('\n').find((l) => l.startsWith('Build Cache'))?.split('\t')[1] ?? ''));
  const { state } = S.load({ dir });
  const builds = new Map();
  try { for (const b of (await WD.storeApi(env)).loadStore().builds ?? []) builds.set(b.id, b.status); } catch { /* the store away: folders count as unknown, never removed */ }
  const cwds = procCwds();
  const root = env.AXF_BUILDS_DIR || '/root/axf-builds';
  f.buildDirs = [];
  if (existsSync(root)) for (const n of readdirSync(root)) {
    const p = join(root, n);
    try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
    // allowed = the folder of an open build (build-id@1: it has an id and is not complete; there is no allowed list)
    f.buildDirs.push({ path: p, build: n, status: builds.size ? (builds.get(n) ?? 'missing') : 'unknown', allowed: builds.size ? !['landed', 'complete', 'built', 'archived', 'rejected', undefined].includes(builds.get(n)) : false, ageDays: Math.floor((Date.now() - newest(p)) / 864e5), inUse: cwds.some((c) => c === p || c.startsWith(`${p}/`)) });
  }
  f.backups = [];
  for (const d of (env.AXF_BACKUP_DIRS || '/root/backups').split(':').filter(Boolean)) {
    if (!existsSync(d)) continue;
    for (const n of readdirSync(d)) { const p = join(d, n); try { const st = statSync(p); f.backups.push({ path: p, ageDays: Math.floor((Date.now() - st.mtimeMs) / 864e5), sizeGb: st.isFile() ? round(st.size / 1e9) : null }); } catch { /* gone */ } }
  }
  return f;
}

// ---------------------------------------------------------------- acting

function freeGb(env) { const r = sh('df', ['-P', '-BG', '/']); const c = r.stdout?.split('\n')[1]?.trim().split(/\s+/); return c ? Number(c[3].replace('G', '')) : null; }

export function act(a, env = process.env) {
  if (env.AXF_EXPECTED_STATE_ACT_LOG) { appendFileSync(env.AXF_EXPECTED_STATE_ACT_LOG, `${JSON.stringify(a)}\n`); return { ok: true }; } // axf-data: not data (test sink)
  const before = ['docker-prune', 'remove-build-dir', 'remove-backup'].includes(a.kind) ? freeGb(env) : null;
  let r;
  if (a.kind === 'enable-unit') { sh('systemctl', ['reset-failed', `axf-expected-state-watchdog.${a.unit}`, 'axf-expected-state-watchdog@path.service', 'axf-expected-state-watchdog@timer.service']); r = sh('systemctl', ['enable', '--now', `axf-expected-state-watchdog.${a.unit}`]); }
  else if (a.kind === 'start-pass') r = sh('systemctl', ['start', '--no-block', 'axf-expected-state-watchdog@guard.service']);
  else if (a.kind === 'docker-prune') r = sh('docker', ['builder', 'prune', '-af', '--filter', 'until=24h'], { timeout: 300000 });
  else if (a.kind === 'remove-build-dir') {
    r = sh('git', ['-C', env.AXF_ROOT || '/opt/axf', 'worktree', 'remove', '--force', a.path], { timeout: 120000 });
    if (r.status !== 0 && existsSync(a.path)) r = sh('rm', ['-rf', '--one-file-system', a.path], { timeout: 300000 });
  } else if (a.kind === 'remove-backup') r = sh('rm', ['-rf', '--one-file-system', a.path], { timeout: 300000 });
  else if (a.kind === 'kill-hog') { try { process.kill(a.pid, 'SIGTERM'); return { ok: true }; } catch (e) { return { ok: false, error: e.code === 'ESRCH' ? 'already gone' : String(e.message) }; } }
  else if (a.kind === 'restart-console') r = sh('docker', ['restart', env.AXF_PIPELINE_CONSOLE || 'axf-console'], { timeout: 180000 });
  else return { ok: false, error: `unknown action ${a.kind}` };
  const ok = !r.error && r.status === 0;
  const after = before !== null ? freeGb(env) : null;
  return { ok, ...(ok ? {} : { error: (r.error?.message || r.stderr || r.stdout || 'failed').trim().slice(0, 200) }), ...(before !== null && after !== null && after > before ? { freedGb: after - before } : {}) };
}

// ---------------------------------------------------------------- one run

export async function run({ dryRun = false, env = process.env, dir = S.storeDir(env) } = {}) {
  const files = WD.wfiles(dir);
  const settings = WD.loadSettings(dir);
  const prev = readJson(files.guard, {}) ?? {};
  const f = await facts(env, dir);
  const outbox = f.console?.up === false || dryRun ? { sent: 0, left: null } : WD.flushOutbox(env, dir);
  const g = G.guardOf(f, settings, prev);
  const sv = G.serverOf(f, settings, { ...prev, ...g.state });
  const actions = [...g.actions, ...sv.actions];
  for (const a of actions) { if (dryRun) { a.ok = null; continue; } Object.assign(a, act(a, env)); }
  const out = { $axf: G.RUN_FRAME, at: f.at, dryRun, actions, events: [...g.events, ...sv.events], findings: sv.findings, outbox,
    facts: { disk: f.disk, load: f.load, cores: f.cores, console: f.console, watchdog: f.watchdog, dockerCacheGb: f.dockerCacheGb } };
  out.lines = actions.map(G.line);
  if (!dryRun) {
    out.alerts = G.alertOfGuard(out).map((al) => ({ key: al.key, ...WD.sendFyi(al, env, { dir, queue: true }) }));
    WD.writeState(files.guard, { $axf: G.SCHEMA, ...sv.state, at: f.at, lastRun: { at: f.at, actions: out.lines.length, findings: sv.findings.map((x) => x.why), events: out.events.map((e) => e.kind) } });
    // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
    if (actions.length || out.events.length || sv.findings.length) appendFileSync(files.guardLog, `${JSON.stringify(out)}\n`);
  }
  return out;
}

export function status({ dir = S.storeDir() } = {}) {
  const st = readJson(WD.wfiles(dir).guard, null);
  const outbox = existsSync(WD.wfiles(dir).outbox) ? readFileSync(WD.wfiles(dir).outbox, 'utf8').split('\n').filter(Boolean).length : 0;
  return { $axf: G.SCHEMA, state: st, outbox };
}

export function log({ dir = S.storeDir(), limit = 20 } = {}) {
  const f = WD.wfiles(dir).guardLog;
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse().slice(0, Math.max(1, Number(limit) || 20));
}

export async function main(argv, env = process.env) {
  const [cmd = 'status', ...rest] = argv;
  const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
  const json = rest.includes('--json');
  const say = (o, text) => console.log(json ? JSON.stringify(o, null, 1) : text);
  if (cmd === 'api') {
    let input = {}; try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { /* empty */ }
    if (rest[0] === 'status') { console.log(JSON.stringify({ ok: true, ...status() })); return 0; }
    if (rest[0] === 'log') { console.log(JSON.stringify({ ok: true, log: log({ limit: input.limit }) })); return 0; }
    console.log(JSON.stringify({ ok: false, code: 'usage', message: `unknown guard api op "${rest[0]}" (status, log)` })); return 2;
  }
  if (cmd === 'run') {
    const r = await run({ dryRun: rest.includes('--dry-run'), env });
    say(r, [`guard ${r.dryRun ? 'dry run' : 'run'} ${r.at}: disk ${(r.facts.disk ?? []).map((d) => `${d.mount} ${d.usePct}%`).join(', ') || '?'}, load ${r.facts.load?.[1] ?? '?'} on ${r.facts.cores} cores, console ${r.facts.console?.up === false ? 'DOWN' : r.facts.console?.up ? 'up' : '?'}`,
      ...r.findings.map((x) => `  found: ${x.why}`), ...r.lines.map((l) => `  ${r.dryRun ? 'would: ' : ''}${l}`), ...r.events.map((e) => `  ${e.kind}: ${e.why}`)].join('\n'));
    return 0;
  }
  if (cmd === 'status') { const s = status(); say(s, s.state ? `guard last ran ${s.state.at}: ${[s.state.watchdogDown ? `watchdog down since ${s.state.watchdogDown}` : 'watchdog up', s.state.consoleDown ? `console down since ${s.state.consoleDown}` : 'console up', s.state.diskHigh ? 'disk high' : '', s.state.loadHigh ? 'load high' : '', s.outbox ? `${s.outbox} alerts held` : ''].filter(Boolean).join(' · ')}` : 'the guard has not run yet'); return 0; }
  if (cmd === 'log') { const l = log({ limit: flag('--limit') }); say(l, l.map((r) => `${r.at}: ${[...r.findings.map((x) => x.why), ...(r.lines ?? []), ...r.events.map((e) => e.kind)].join(' | ')}`).join('\n') || 'nothing logged yet'); return 0; }
  console.error('usage: guard.mjs run [--dry-run] | status | log [--limit n] (see the header)'); return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
}
