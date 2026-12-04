#!/usr/bin/env node
/**
 * watchdog: keeps the Pipeline Autofixer's headless session alive until its run passes (autofix@1, Pipeline 2.0).
 *
 * Brett, Nov 28 2026: "a headless session on the VPS that does everything needed to fix the pipeline with zero human
 * intervention". run.sh starts it; this restarts whatever dies. axf-pipeline-autofixer-watchdog.timer runs `tick`
 * every 2 minutes.
 *
 *   node deploy/pipeline-autofixer/watchdog.mjs tick [--dry-run] [--json]   one check (the timer's call)
 *   node deploy/pipeline-autofixer/watchdog.mjs beat [--cost <usd>]         the session's heartbeat: `autofixer.mjs run
 *                                                                           heartbeat`, plus the watchdog's nudge
 *   node deploy/pipeline-autofixer/watchdog.mjs status [--json]             what the last tick saw and did
 *   node deploy/pipeline-autofixer/watchdog.mjs checks [--json]             the standing checks' last results
 *   node deploy/pipeline-autofixer/watchdog.mjs checks run [--dry-run] [--json]   run the standing checks now
 *
 * One tick reads the pipeline's stop state first (checks.mjs: deploy/watchdog/stop.mjs, the dispatcher or the lander
 * switched off or paused). While it is stopped nothing is launched, restarted or nudged (action `held`). Then, from the
 * run's state (`autofixer.mjs status --json`):
 *   passed           stop relaunching: nothing is started again (a leftover transcript follower is stopped once the
 *                    session is gone).
 *   stopped          someone stopped the run on purpose: nothing is started again.
 *   no run yet       start one (run.sh).
 *   session gone, or no heartbeat for STALE_MIN (10) minutes
 *                    restart: kill what is left of the session, `run state restarting` (its running rows end as fail),
 *                    a `restart` activity with the reason, the command and the launcher's answer, then
 *                    `run.sh --resume`, which starts it again with the task memory first in its brief, so nothing is
 *                    forgotten. At most MAX_RESTARTS (6) in an hour; past that the tick waits and logs why.
 *   alive            `autofixer.mjs task due` exit 4 (20 minutes since the last re-read, or stuck) sends the session a
 *                    nudge: <home>/nudge.json, delivered by `beat` (the session's heartbeat command) as a NUDGE line
 *                    telling it to re-read its task memory now, and recorded as a `check` activity. One nudge per
 *                    re-read: the next one only after the session re-read. A dead transcript follower is restarted.
 *
 * After that the same tick runs the standing checks (checks.mjs, at most every 4 minutes): stalled lander PRs, builds
 * left active after their PRs merged, post-landing deploys (a red publish run gets a fix build at once, never while
 * the pipeline is stopped or main is held). Their last results are the `checks` record (data-store@1).
 *
 * A headless `claude -p` session reads its prompt once and takes no input after it, so the nudge travels on the one
 * command the session runs every few minutes anyway (its heartbeat); the launch brief run.sh writes tells it so.
 *
 * Heartbeat age is measured from the newest of the run's lastSeenAt / startedAt, the tmux session's creation time and
 * the last launch, so a session that just started is not restarted before its first heartbeat. The session runs outside
 * the build slots (run.sh: claude-headless.sh --no-slot), so a launch never waits in a queue: it starts or it failed.
 *
 * Environment: AXF_AUTOFIX_REPO, AXF_AUTOFIX_HOME, AXF_AUTOFIX_NAME, AXF_AUTOFIX_PLUGIN (as run.sh),
 * AXF_AUTOFIX_RUN_SH (default run.sh beside this), AXF_AUTOFIX_STALE_MIN (10), AXF_AUTOFIX_MAX_RESTARTS (6 an hour),
 * AXF_AUTOFIX_NOW (ISO time: pins the clock, tests). Host-local files in <home>: watchdog.json (last tick and the
 * restart times), watchdog.log (one JSON line per tick that did something), nudge.json.
 * Exit codes: 0 done, 1 failed, 2 usage, 4 (`beat`) re-read the task memory now.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './checks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const STALE_MIN = 10;
export const MAX_RESTARTS = 6;
export const EXIT = { ok: 0, failed: 1, usage: 2, due: 4 };

export function paths(env = process.env) {
  const repo = resolve(env.AXF_AUTOFIX_REPO || join(HERE, '..', '..'));
  const home = env.AXF_AUTOFIX_HOME || (process.getuid?.() === 0 ? '/var/lib/axf-pipeline-autofixer' : join(env.HOME || homedir(), '.axf', 'pipeline-autofixer'));
  // the real path: a node CLI started through a symlinked path does not see itself as the main module
  const plugin = real(env.AXF_AUTOFIX_PLUGIN || join(repo, 'apps', 'console-web', 'plugins', 'pipeline-autofixer')); // axf-plugin:pipeline-autofixer
  const name = env.AXF_AUTOFIX_NAME || 'pipeline-autofixer-run';
  return {
    repo, home, plugin, name, cli: join(plugin, 'autofixer.mjs'), runSh: env.AXF_AUTOFIX_RUN_SH || join(HERE, 'run.sh'),
    state: join(home, 'watchdog.json'), log: join(home, 'watchdog.log'), nudge: join(home, 'nudge.json'),
    launch: join(home, 'launch.json'), follower: join(home, 'transcript.pid'),
  };
}

const cliRel = (p) => relative(realpathSafe(p.repo), p.cli) || p.cli;
const realpathSafe = (x) => { try { return realpathSync(x); } catch { return x; } };
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const ms = (t) => { const n = Date.parse(t || ''); return Number.isNaN(n) ? 0 : n; };
const nowOf = (env) => ms(env.AXF_AUTOFIX_NOW) || Date.now();
const iso = (t) => new Date(t).toISOString();
const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); } // axf-data: not data (the watchdog's host-local state; the run itself is in the plugin's data through autofixer.mjs)
const clip = (s, n = 600) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// ---------------------------------------------------------------- the world (every outside call in one place, so tests can swap it)

export function world(env = process.env) {
  const p = paths(env);
  const run = (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { cwd: p.repo, encoding: 'utf8', env, timeout: opts.timeout ?? 120000, maxBuffer: 64 << 20 });
    return { code: r.status ?? (r.error ? 1 : 0), out: String(r.stdout || ''), err: String(r.stderr || r.error?.message || '') };
  };
  const af = (...args) => run(process.execPath, [p.cli, ...args]);
  const cw = C.checksWorld(env, { folder: basename(p.plugin) });
  const re = new RegExp(`^axf-${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(--[A-Za-z0-9._-]+|-[0-9]{6})*$`);
  return {
    p,
    checks: cw,
    stop: () => cw.stop(),
    status() { const r = af('status', '--json'); if (r.code !== 0) return { error: clip(r.err || r.out, 300) }; try { return JSON.parse(r.out); } catch { return { error: 'autofixer.mjs status --json printed no JSON' }; } },
    taskDue() { return af('task', 'due').code === EXIT.due; },
    af,
    sessions() {
      // creation time first, then a space: without a UTF-8 locale (systemd, a clean env) tmux prints a tab in -F as '_'
      const r = run('tmux', ['ls', '-F', '#{session_created} #{session_name}']);
      if (r.code !== 0) return [];
      return r.out.split('\n').map((l) => { const i = l.indexOf(' '); return i < 0 ? ['', ''] : [l.slice(i + 1), l.slice(0, i)]; })
        .filter(([n]) => n && re.test(n)).map(([n, c]) => ({ name: n, createdAt: Number(c) * 1000 || 0 }));
    },
    kill(name) { return run('tmux', ['kill-session', '-t', `=${name}`]).code === 0; },
    launch(args) { return run('bash', [p.runSh, ...args], { timeout: 300000 }); },
    follower() { const [pid, runId] = (existsSync(p.follower) ? readFileSync(p.follower, 'utf8') : '').trim().split(/\s+/); return { pid: Number(pid) || 0, runId: runId || '', alive: alive(Number(pid)) }; },
    stopFollower(pid) { try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; } },
  };
}
function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

// ---------------------------------------------------------------- decide (pure)

/**
 * What one tick does. → { action, why, ageMin? }
 *   action: none | held | passed | stopped | launch | restart | backoff | nudge | follower | error
 * `stop` is the pipeline's stop state ({ stopped, why }): while it is on, nothing is started (held).
 */
export function decide({ stop = null, status, sessions = [], launch = null, due = false, follower = null, restarts = [], now, staleMin = STALE_MIN, maxRestarts = MAX_RESTARTS, nudge = null }) {
  if (stop?.stopped) return { action: 'held', why: `the pipeline is stopped: ${stop.why || 'a service is switched off'}. Nothing launched, restarted or nudged` };
  if (!status || status.error) return { action: 'error', why: `the run's state cannot be read: ${status?.error || 'nothing came back'}` };
  const run = status.run || {};
  if (run.state === 'passed') return { action: 'passed', why: `run ${run.id} passed: not relaunching`, stopFollower: !sessions.length && !!follower?.alive };
  if (run.state === 'stopped') return { action: 'stopped', why: `run ${run.id} was stopped: not relaunching` };
  if (!run.id) return { action: 'launch', why: 'no run yet' };
  const recent = restarts.filter((t) => now - ms(t) < 3600000);
  const restart = (why, extra = {}) => (recent.length >= maxRestarts
    ? { action: 'backoff', why: `${why}; ${recent.length} restarts in the last hour (max ${maxRestarts}): waiting`, ...extra }
    : { action: 'restart', why, ...extra });
  if (!sessions.length) return restart('the session is gone');
  const seen = Math.max(ms(run.lastSeenAt), ms(run.startedAt), ...sessions.map((s) => s.createdAt || 0), ms(launch?.at));
  const ageMin = seen ? Math.floor((now - seen) / 60000) : Infinity;
  if (ageMin >= staleMin) return restart(`no heartbeat for ${Number.isFinite(ageMin) ? `${ageMin} min` : 'ever'}`, { ageMin });
  if (follower && !follower.alive) return { action: 'follower', why: 'the transcript follower is not running', ageMin };
  if (due) {
    const pending = nudge && ms(nudge.at) > ms(run.lastTaskReadAt) && nudge.run === run.id;
    if (!pending) return { action: 'nudge', why: 'the task memory is due for a re-read', ageMin };
  }
  return { action: 'none', why: `alive (last heard ${ageMin} min ago)`, ageMin };
}

// ---------------------------------------------------------------- tick

const lastLine = (s) => clip(String(s || '').trim().split('\n').filter(Boolean).pop() || '', 300);
function openActivity(w, kind, title) {
  const r = w.af('activity', 'open', '--kind', kind, '--title', title, '--json');
  if (r.code !== 0) return '';
  try { const j = JSON.parse(r.out); return j.id || j.activity?.id || ''; } catch { return lastLine(r.out).split(/\s+/)[0] || ''; }
}

export async function tick({ env = process.env, w = world(env), dry = false } = {}) {
  const p = w.p;
  const now = nowOf(env);
  const st = readJson(p.state, {}) || {};
  const stop = await w.stop();
  const status = w.status();
  const sessions = status.error ? [] : w.sessions();
  const runState = status.run?.state;
  const live = !status.error && status.run?.id && !['passed', 'stopped'].includes(runState);
  const due = live && sessions.length ? w.taskDue() : false;
  const d = decide({
    stop, status, sessions, launch: readJson(p.launch), due, follower: status.run?.id ? w.follower() : null, restarts: st.restarts || [], now,
    staleMin: num(env.AXF_AUTOFIX_STALE_MIN, STALE_MIN), maxRestarts: num(env.AXF_AUTOFIX_MAX_RESTARTS, MAX_RESTARTS), nudge: readJson(p.nudge),
  });
  const res = { at: iso(now), run: status.run?.id || '', state: runState || '', sessions: sessions.map((s) => s.name), ...d, dry };
  res.checks = await standing({ env, w, now, dry });
  if (dry) return res;
  const restarts = (st.restarts || []).filter((t) => now - ms(t) < 3600000);

  if (d.action === 'launch') {
    const r = w.launch(['--json']);
    res.ok = r.code === 0; res.launcher = lastLine(r.out || r.err);
  } else if (d.action === 'restart') {
    for (const s of sessions) w.kill(s.name);
    const moved = w.af('run', 'state', 'restarting');
    const id = openActivity(w, 'restart', `Watchdog restart: ${d.why}`);
    const cmd = `bash deploy/pipeline-autofixer/run.sh --resume --reason "${d.why}"`;
    if (id) w.af('activity', 'log', id, '--cmd', cmd, '--output', `Run ${status.run.id} (${runState}): ${d.why}.${sessions.length ? ` Killed ${sessions.map((s) => s.name).join(', ')}.` : ''}${moved.code ? ` run state restarting: ${lastLine(moved.err || moved.out)}` : ''}`);
    const r = w.launch(['--resume', '--reason', d.why, '--json']);
    res.ok = r.code === 0; res.launcher = lastLine(r.out || r.err); res.activity = id;
    if (id) {
      w.af('activity', 'log', id, '--output', `run.sh exit ${r.code}: ${res.launcher}`, ...(r.code ? ['--error', res.launcher] : []));
      w.af('activity', 'close', id, '--state', r.code === 0 ? 'pass' : 'fail');
    }
    restarts.push(iso(now));
  } else if (d.action === 'follower') {
    const r = w.launch(['--follow-only']);
    res.ok = r.code === 0; res.launcher = lastLine(r.out || r.err);
  } else if (d.action === 'nudge') {
    writeJson(p.nudge, { $axf: 'autofix-nudge@1', at: iso(now), run: status.run.id, text: `Re-read your task memory now: node ${cliRel(p)} task reread` });
    const id = openActivity(w, 'check', 'Watchdog: task memory re-read due, nudged the session');
    if (id) {
      w.af('activity', 'log', id, '--cmd', `node ${cliRel(p)} task due`, '--output', 'exit 4: the task memory is due for a re-read. The nudge is delivered with the session\'s next heartbeat (watchdog.mjs beat).');
      w.af('activity', 'close', id, '--state', 'pass');
    }
    res.ok = true; res.activity = id;
  } else if (d.action === 'passed' && d.stopFollower) {
    const f = w.follower(); res.ok = w.stopFollower(f.pid); rmSync(p.nudge, { force: true });
  }
  writeJson(p.state, { $axf: 'autofix-watchdog@1', lastTick: res, restarts });
  // a stop is one log line when it begins, not one per tick
  const quiet = ['none', 'passed', 'stopped'].includes(d.action) || (d.action === 'held' && st.lastTick?.action === 'held');
  if (!quiet || d.stopFollower || res.checks?.actions?.length) {
    mkdirSync(dirname(p.log), { recursive: true });
    appendFileSync(p.log, `${JSON.stringify(res)}\n`); // axf-data: not data (host-local action log)
  }
  return res;
}

/**
 * The standing checks inside the tick: at most every AXF_AUTOFIX_CHECKS_EVERY_MIN (4) minutes, never with
 * AXF_AUTOFIX_CHECKS=off. A dry tick runs them dry (nothing started, nothing written). → a short summary, or null
 */
async function standing({ env, w, now, dry }) {
  if (env.AXF_AUTOFIX_CHECKS === 'off' || !w.checks) return null;
  try {
    const prev = await w.checks.read().catch(() => null);
    if (!dry && !C.due(prev, now, num(env.AXF_AUTOFIX_CHECKS_EVERY_MIN, C.EVERY_MIN))) return { ran: false, at: prev?.at || '' };
    const doc = await C.runChecks({ env, w: w.checks, now, dry });
    const actions = Object.values(doc.checks).flatMap((r) => r.actions || []);
    return { ran: true, at: doc.at, halted: doc.halted, states: Object.fromEntries(Object.entries(doc.checks).map(([k, r]) => [k, r.state])), actions };
  } catch (e) { return { ran: false, error: clip(e?.message, 300) }; }
}

// ---------------------------------------------------------------- beat

/** The session's heartbeat: autofixer.mjs run heartbeat, then the nudge if one waits. → exit code */
export function beat({ env = process.env, w = world(env), cost, write = (s) => process.stdout.write(s) } = {}) {
  const r = w.af('run', 'heartbeat', ...(cost != null ? ['--cost', String(cost)] : []));
  write(r.out); if (r.err) process.stderr.write(r.err);
  const n = readJson(w.p.nudge);
  if (!n) return r.code;
  const s = w.status();
  if (!s.error && (s.run?.id !== n.run || ms(s.run?.lastTaskReadAt) >= ms(n.at))) { rmSync(w.p.nudge, { force: true }); return r.code; }
  write(`NUDGE from the watchdog (${n.at}): ${n.text}\n`);
  return r.code || EXIT.due;
}

// ---------------------------------------------------------------- cli

const HELP = `watchdog.mjs tick [--dry-run] [--json] | beat [--cost <usd>] | status [--json] | checks [--json] | checks run [--dry-run] [--json]`;
export async function main(argv = process.argv.slice(2), env = process.env) {
  const [cmd] = argv; const json = argv.includes('--json');
  const flag = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
  if (cmd === 'tick') {
    const res = await tick({ env, dry: argv.includes('--dry-run') });
    process.stdout.write(json ? `${JSON.stringify(res)}\n` : `${res.at} ${res.action}: ${res.why}${res.launcher ? ` · ${res.launcher}` : ''}\n`);
    return res.action === 'error' || res.ok === false ? EXIT.failed : EXIT.ok;
  }
  if (cmd === 'checks') {
    const cw = world(env).checks;
    const doc = argv[1] === 'run' ? await C.runChecks({ env, w: cw, now: nowOf(env), dry: argv.includes('--dry-run') }) : await cw.read();
    process.stdout.write(json ? `${JSON.stringify(C.view(doc))}\n` : `${C.lines(doc)}\n`);
    return EXIT.ok;
  }
  if (cmd === 'beat') return beat({ env, cost: flag('cost') });
  if (cmd === 'status') {
    const st = readJson(paths(env).state, {}) || {};
    process.stdout.write(json ? `${JSON.stringify(st)}\n` : st.lastTick ? `${st.lastTick.at} ${st.lastTick.action}: ${st.lastTick.why} · ${(st.restarts || []).length} restart(s) in the last hour\n` : 'no tick yet\n');
    return EXIT.ok;
  }
  process.stdout.write(`${HELP}\n`);
  return cmd === 'help' || cmd === '--help' ? EXIT.ok : EXIT.usage;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
