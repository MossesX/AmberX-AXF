#!/usr/bin/env node
/**
 * loop.mjs — the overnight check-in's settings and controls (deploy/claude-loop; claude-loop@1).
 *
 * The one true source of the check-in's settings (settings-sources@1: `checkin.*`, owner this module) is one file:
 *   <shared>/claude-loop/settings.json      { checkinOn, everyMin, claudeModel, claudeAccount, timeLimitMin }
 * <shared> is the hub data folder the host and the console's container both see (/projects/amberx-axf/_data); a host
 * without it keeps the file in the check-in's own data folder (~/hub/data/amberx-axf/claude-loop). run.sh reads the
 * settings before every run (`get --sh`), the timer takes the interval from them (`apply` writes the drop-in
 * claude-loop.timer.d/interval.conf), and every surface changes them through this file's CLI: the console's REST
 * routes, the plugin commands behind MCP and voice, and a shell.
 *
 *   node deploy/claude-loop/loop.mjs get [key] [--json|--sh]     the settings (--sh: key=value lines for run.sh)
 *   node deploy/claude-loop/loop.mjs set key=value… [--by who]   change settings (validated; unknown keys refused)
 *   node deploy/claude-loop/loop.mjs on | off [--by who]         the switch (off: the timer still ticks, run.sh does nothing)
 *   node deploy/claude-loop/loop.mjs run [--by who]              one check-in now, whatever the switch says. On the host
 *                                                                it runs here; elsewhere it leaves a request the host
 *                                                                picks up within a minute (claude-loop-apply.path)
 *   node deploy/claude-loop/loop.mjs status [--json]             settings, the timer, the last runs, the live session
 *   node deploy/claude-loop/loop.mjs apply                       host only: the interval onto the timer, and a waiting
 *                                                                run request (run by claude-loop-apply.service)
 *
 * Settings (each name is the check-in's alone: settings-sources@1 allows one store per key name):
 *   checkinOn (on/off, default on) · everyMin (5-720, default 30) · claudeModel (opus | fable, default opus; never
 *   Sonnet or Haiku) · claudeAccount ('' = the launcher's worker routing, else a saved Claude account's name) ·
 *   timeLimitMin (5-120, default 25: a check-in older than this is ended by the next run).
 * `set` also takes the short names interval=, model=, account=, timeout= (input only).
 * It never queues or starts a build: it has no such command (deploy/claude-loop/test.sh).
 *
 * Environment: AXF_LOOP_DATA (the data folder), AXF_LOOP_SHARED (the shared folder), AXF_SYSTEMD_DIR, AXF_SYSTEMCTL,
 * AXF_TMUX (tests).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'claude-loop@1';
export const STORE = 'deploy/claude-loop/loop.mjs'; // the settings-sources owner of every checkin.* key
export const DEFAULTS = Object.freeze({ checkinOn: true, everyMin: 30, claudeModel: 'opus', claudeAccount: '', timeLimitMin: 25 });
/** Short names the CLI also takes (`set interval=60`): input only, never stored. */
export const SHORT = Object.freeze({ on: 'checkinOn', enabled: 'checkinOn', interval: 'everyMin', every: 'everyMin', model: 'claudeModel', account: 'claudeAccount', timeout: 'timeLimitMin' });
export const KEYS = Object.freeze(Object.keys(DEFAULTS));
export const LIMITS = Object.freeze({ everyMin: [5, 720], timeLimitMin: [5, 120] });
export const MODELS = Object.freeze(['opus', 'fable']);
/** What each setting is, for every surface that lists them (REST, the Settings search, help). */
export const LABELS = Object.freeze({
  checkinOn: 'Overnight check-in on', everyMin: 'Check-in every (minutes)', claudeModel: 'Check-in model', claudeAccount: 'Check-in Claude account', timeLimitMin: 'Check-in time limit (minutes)',
});
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,39}$/;
const HERE = dirname(fileURLToPath(import.meta.url));
const SESSION_RE = /^axf-claude-loop(--[A-Za-z0-9._-]+|-[0-9]{6})*$/;

export class SettingError extends Error { constructor(m, key = '') { super(m); this.code = 'invalid'; this.key = key; } }

const bool = (v) => (typeof v === 'boolean' ? v : ['on', 'true', '1', 'yes'].includes(String(v).toLowerCase()) ? true : ['off', 'false', '0', 'no'].includes(String(v).toLowerCase()) ? false : null);

/** One value, validated → the stored value. Throws SettingError (code 'invalid') with a plain reason. */
export function validate(key, value) {
  if (!KEYS.includes(key)) throw new SettingError(`unknown setting "${key}" (the check-in's settings: ${KEYS.join(', ')})`, key);
  if (key === 'checkinOn') { const b = bool(value); if (b === null) throw new SettingError('checkinOn is on or off', key); return b; }
  if (key in LIMITS) {
    const n = Number(value); const [lo, hi] = LIMITS[key];
    if (value === '' || value === null || !Number.isInteger(n) || n < lo || n > hi) throw new SettingError(`${key} is a whole number from ${lo} to ${hi}`, key);
    return n;
  }
  if (key === 'claudeModel') { const m = String(value ?? '').toLowerCase(); if (!MODELS.includes(m)) throw new SettingError(`claudeModel is ${MODELS.join(' or ')} (never Sonnet or Haiku)`, key); return m; }
  const a = String(value ?? '').trim();
  if (a && !ACCOUNT_RE.test(a)) throw new SettingError('claudeAccount is a saved Claude account\'s name, or empty for the launcher\'s own pick', key);
  return a;
}

/** A stored document → the settings: every key present, a bad stored value replaced by its default. */
export function normSettings(doc) {
  const out = { ...DEFAULTS };
  for (const k of KEYS) { if (doc && doc[k] !== undefined) { try { out[k] = validate(k, doc[k]); } catch { /* the default stands */ } } }
  return out;
}

/** The drop-in that puts the interval on the timer (an empty assignment first: it replaces the unit's own value). */
export const timerDropin = (intervalMin) => `# Written by deploy/claude-loop/loop.mjs apply: the check-in's interval setting (checkin.everyMin).\n[Timer]\nOnUnitActiveSec=\nOnUnitActiveSec=${validate('everyMin', intervalMin)}min\n`;

export function paths(env = process.env) {
  const data = resolve(env.AXF_LOOP_DATA || join(env.HOME || homedir() || '/root', 'hub', 'data', 'amberx-axf', 'claude-loop'));
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  const shared = resolve(env.AXF_LOOP_SHARED || (existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'claude-loop') : data));
  return { data, shared, settings: join(shared, 'settings.json'), request: join(shared, 'run-request.json'), status: join(shared, 'status.json'), history: join(shared, 'settings.log.jsonl'),
    memory: join(data, 'memory.md'), log: join(data, 'loop.log'), run: join(HERE, 'run.sh'),
    dropin: join(env.AXF_SYSTEMD_DIR || '/etc/systemd/system', 'claude-loop.timer.d', 'interval.conf') };
}

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
// axf-data: not data (host-local settings of one host service, shared with the console through the hub data folder)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); }

export const load = (env = process.env) => normSettings(readJson(paths(env).settings, {}));

/** Change settings: every key validated first, nothing written when one is refused. → { settings, changed: [key] } */
export function save(patch, { by = 'cli', env = process.env, at = new Date().toISOString() } = {}) {
  const p = paths(env); const cur = load(env); const next = { ...cur }; const changed = [];
  for (const [k, v] of Object.entries(patch ?? {})) { const val = validate(k, v); if (val !== cur[k]) { next[k] = val; changed.push(k); } }
  if (changed.length) {
    writeJson(p.settings, { $axf: SCHEMA, ...next, updatedAt: at, updatedBy: String(by).slice(0, 80) });
    try { appendFileSync(p.history, `${JSON.stringify({ at, by: String(by).slice(0, 80), changed: Object.fromEntries(changed.map((k) => [k, { from: cur[k], to: next[k] }])) })}\n`); } catch { /* the history is a convenience */ } // axf-data: not data (a host-local journal of setting changes beside the settings file)
  }
  return { settings: next, changed };
}

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20e3, ...opts });
/** Is this the host the check-in runs on (systemd with the check-in's timer installed)? */
export function onHost(env = process.env) {
  if (env.AXF_LOOP_HOST === '1') return true;
  if (env.AXF_LOOP_HOST === '0') return false;
  return existsSync(join(env.AXF_SYSTEMD_DIR || '/etc/systemd/system', 'claude-loop.timer'));
}

/** Host only: the interval onto the timer (a drop-in, then a reload and a timer restart when it changed). */
export function apply({ env = process.env } = {}) {
  const p = paths(env); const s = load(env); const sc = env.AXF_SYSTEMCTL || 'systemctl';
  const out = { ok: true, everyMin: s.everyMin, timer: 'unchanged', ran: false, note: '' };
  if (!onHost(env)) return { ...out, ok: false, note: 'not the check-in\'s host (no claude-loop.timer here): nothing applied' };
  const want = timerDropin(s.everyMin);
  let have = ''; try { have = readFileSync(p.dropin, 'utf8'); } catch { have = ''; }
  if (have !== want) {
    mkdirSync(dirname(p.dropin), { recursive: true }); writeFileSync(p.dropin, want, { mode: 0o644 });
    const r1 = sh(sc, ['daemon-reload']); const r2 = sh(sc, ['restart', 'claude-loop.timer']);
    out.timer = r1.status === 0 && r2.status === 0 ? `every ${s.everyMin} min` : 'written; systemctl did not take it';
    if (r1.status !== 0 || r2.status !== 0) { out.ok = false; out.note = String(r1.stderr || r2.stderr || r1.error?.message || r2.error?.message || '').trim().slice(0, 200); }
  }
  // a run somebody asked for from the console (it cannot start sessions on the host itself)
  const req = readJson(p.request);
  if (req?.at) {
    rmSync(p.request, { force: true });
    const r = runNow({ by: req.by || 'console', env });
    out.ran = r.ok; if (!r.ok) out.note = r.error;
  }
  return out;
}

/** One check-in now (the switch is not asked). On the host it starts; elsewhere a request is left for the host. */
export function runNow({ by = 'cli', env = process.env, at = new Date().toISOString() } = {}) {
  const p = paths(env);
  if (!onHost(env)) { writeJson(p.request, { at, by: String(by).slice(0, 80) }); return { ok: true, requested: true, say: 'The host starts a check-in within a minute.' }; }
  const r = sh('bash', [p.run, '--force'], { timeout: 300e3, env: { ...env, AXF_LOOP_DATA: p.data } });
  const line = String(r.stdout || '').trim().split('\n').pop() || '';
  if (r.status !== 0) return { ok: false, requested: false, error: (String(r.stderr || '').trim().split('\n').pop() || line || 'run.sh failed').slice(0, 300) };
  return { ok: true, requested: false, say: line || 'Nothing started: a check-in is already running.' };
}

/** What every surface shows: the settings, the timer, the live session, the last log lines. The host also writes it to
 *  <shared>/status.json, which is what a console in a container reads. */
export function status({ env = process.env, at = new Date().toISOString() } = {}) {
  const p = paths(env); const s = load(env);
  const base = { $axf: 'claude-loop-status@1', at, settings: s, labels: LABELS, limits: LIMITS, models: MODELS, owner: STORE, files: { settings: p.settings, memory: p.memory, log: p.log } };
  if (!onHost(env)) { const seen = readJson(p.status, null); return { ...base, host: false, timer: seen?.timer ?? null, session: seen?.session ?? '', lastRuns: seen?.lastRuns ?? [], seenAt: seen?.at ?? '' }; }
  const sc = env.AXF_SYSTEMCTL || 'systemctl'; const tmux = env.AXF_TMUX || 'tmux';
  const show = sh(sc, ['show', 'claude-loop.timer', '-p', 'ActiveState,NextElapseUSecRealtime,LastTriggerUSec']);
  const prop = Object.fromEntries(String(show.stdout || '').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const ls = sh(tmux, ['ls', '-F', '#{session_name}']);
  const session = String(ls.stdout || '').split('\n').find((n) => SESSION_RE.test(n.trim())) || '';
  let lastRuns = []; try { lastRuns = readFileSync(p.log, 'utf8').split('\n').filter((l) => l.startsWith('=== ')).slice(-8).map((l) => l.slice(4)); } catch { lastRuns = []; }
  const st = { ...base, host: true, timer: { state: prop.ActiveState || 'unknown', next: prop.NextElapseUSecRealtime || '', last: prop.LastTriggerUSec || '' }, session: session.trim(), lastRuns, seenAt: at };
  try { writeJson(p.status, { at, timer: st.timer, session: st.session, lastRuns }); } catch { /* a read-only shared folder: the answer still stands */ }
  return st;
}

function main(argv) {
  const json = argv.includes('--json'); const shOut = argv.includes('--sh');
  const bi = argv.indexOf('--by'); const by = (bi >= 0 && argv[bi + 1]) || process.env.AXF_ACTOR || 'cli';
  const rest = argv.filter((a, i) => !a.startsWith('--') && !(bi >= 0 && i === bi + 1));
  const [cmd = 'get', ...args] = rest;
  const print = (o, text) => { console.log(json ? JSON.stringify(o) : text); };
  const refuse = (e) => { process.exitCode = e.code === 'invalid' ? 2 : 1; print({ ok: false, error: e.message, code: e.code || 'error', key: e.key || '' }, `refused: ${e.message}`); };
  try {
    if (cmd === 'get') {
      const s = load();
      if (args[0]) { args[0] = SHORT[args[0]] ?? args[0]; if (!KEYS.includes(args[0])) throw new SettingError(`unknown setting "${args[0]}" (${KEYS.join(', ')})`, args[0]); return print({ ok: true, key: args[0], value: s[args[0]] }, String(s[args[0]] === true ? 'on' : s[args[0]] === false ? 'off' : s[args[0]])); }
      if (shOut) return console.log(KEYS.map((k) => `${k}=${s[k] === true ? 'on' : s[k] === false ? 'off' : s[k]}`).join('\n'));
      return print({ ok: true, settings: s, labels: LABELS, limits: LIMITS, models: MODELS, owner: STORE }, KEYS.map((k) => `${k} = ${s[k] === true ? 'on' : s[k] === false ? 'off' : s[k] === '' ? '(the launcher picks)' : s[k]}   ${LABELS[k]}`).join('\n'));
    }
    if (cmd === 'set' || cmd === 'on' || cmd === 'off') {
      const patch = cmd === 'set' ? Object.fromEntries(args.map((a) => { const i = a.indexOf('='); if (i < 1) throw new SettingError(`set takes key=value (got "${a}")`); return [SHORT[a.slice(0, i)] ?? a.slice(0, i), a.slice(i + 1)]; })) : { checkinOn: cmd === 'on' };
      if (cmd === 'set' && !args.length) throw new SettingError('set takes key=value…');
      const r = save(patch, { by });
      const applied = onHost() && r.changed.includes('everyMin') ? apply() : null;
      return print({ ok: true, settings: r.settings, changed: r.changed, ...(applied ? { timer: applied.timer } : {}) }, r.changed.length ? `saved: ${r.changed.map((k) => `${k} = ${r.settings[k] === true ? 'on' : r.settings[k] === false ? 'off' : r.settings[k] || '(the launcher picks)'}`).join(', ')}${applied ? ` · timer ${applied.timer}` : ''}` : 'nothing to change');
    }
    if (cmd === 'run') { const r = runNow({ by }); if (!r.ok) process.exitCode = 1; return print(r, r.ok ? r.say : `failed: ${r.error}`); }
    if (cmd === 'apply') { const r = apply(); if (!r.ok) process.exitCode = 1; return print(r, `interval ${r.everyMin} min · timer ${r.timer}${r.ran ? ' · a requested check-in started' : ''}${r.note ? ` · ${r.note}` : ''}`); }
    if (cmd === 'status') {
      const st = status();
      return print({ ok: true, ...st }, [`check-in: ${st.settings.checkinOn ? 'on' : 'off'} · every ${st.settings.everyMin} min · ${st.settings.claudeModel}${st.settings.claudeAccount ? ` · ${st.settings.claudeAccount}` : ''}`, st.host ? `timer ${st.timer.state}${st.timer.next ? `, next ${st.timer.next}` : ''}` : `seen from the console (host status of ${st.seenAt || 'never'})`, st.session ? `running: ${st.session}` : 'not running now', ...st.lastRuns.slice(-3)].join('\n'));
    }
    process.exitCode = 2; return print({ ok: false, error: `unknown command "${cmd}"`, code: 'usage' }, 'usage: loop.mjs get [key] | set key=value… | on | off | run | status | apply   [--json] [--by who]');
  } catch (e) { return refuse(e); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
