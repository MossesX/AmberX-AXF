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
 * A failed check-in is never silent (<shared>/claude-loop/last-run.json, claude-loop-last-run@1):
 *   node deploy/claude-loop/loop.mjs last-run                    the last launch as JSON (read-only; run.sh status)
 *   node deploy/claude-loop/loop.mjs record --exit N [--reason "…"] [--via run|unit]
 *                                                                run.sh after every launch: a failure (launcher
 *                                                                refusal, exit 3, or any non-zero) alerts Brett ONCE
 *                                                                (key claude-loop-failed, the launcher's last line as
 *                                                                the reason); a good run clears it
 *   node deploy/claude-loop/loop.mjs unit-failed                 claude-loop-failed.service (OnFailure= of the check-in's
 *                                                                unit): a failed unit state goes through the same record
 *
 * Settings (each name is the check-in's alone: settings-sources@1 allows one store per key name):
 *   checkinOn (on/off, default on) · everyMin (5-720, default 30) · claudeModel (opus | fable, default opus; never
 *   Sonnet or Haiku) · claudeAccount ('' = the launcher's worker routing, else a saved Claude account's name) ·
 *   timeLimitMin (5-120, default 25: a check-in older than this is ended by the next run).
 * `set` also takes the short names interval=, model=, account=, timeout= (input only).
 *
 * Brett's orders (the one way the check-in moves a build forward). It never queues, starts or releases a build on its
 * own. A line in the memory file tagged BRETT ORDER or BRETT STANDING ORDER (Brett's own words, written by him or
 * relayed by Claude from his voice or chat) that says to queue a named build, optionally when a condition is met, is
 * Brett queueing it: parseOrders() reads those lines, queueDecision() is the guard, queueOnOrder() does it through
 * Pipeline 2 (send, split, wait for the split, queue), notes the result in the memory file and pushes Brett once.
 * A note that is not tagged authorizes nothing. A held or stopped build stays so unless the order names it.
 *   node deploy/claude-loop/loop.mjs orders [--json]                       the orders in the memory file
 *   node deploy/claude-loop/loop.mjs follow-order <build> [--met "<how>"]  act on Brett's order for one build; --met
 *                                                                          says how a free-text condition was checked
 *
 * Environment: AXF_LOOP_DATA (the data folder), AXF_LOOP_SHARED (the shared folder), AXF_LOOP_REPO (the checkout the
 * pipeline commands run from), AXF_SYSTEMD_DIR, AXF_SYSTEMCTL, AXF_TMUX, AXF_LOOP_NOTIFY_LOG (tests).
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
    lastRun: join(shared, 'last-run.json'),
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
  if (!onHost(env)) { const seen = readJson(p.status, null); return { ...base, host: false, timer: seen?.timer ?? null, session: seen?.session ?? '', lastRuns: seen?.lastRuns ?? [], lastRun: lastRun(env), seenAt: seen?.at ?? '' }; }
  const sc = env.AXF_SYSTEMCTL || 'systemctl'; const tmux = env.AXF_TMUX || 'tmux';
  const show = sh(sc, ['show', 'claude-loop.timer', '-p', 'ActiveState,NextElapseUSecRealtime,LastTriggerUSec']);
  const prop = Object.fromEntries(String(show.stdout || '').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const ls = sh(tmux, ['ls', '-F', '#{session_name}']);
  const session = String(ls.stdout || '').split('\n').find((n) => SESSION_RE.test(n.trim())) || '';
  let lastRuns = []; try { lastRuns = readFileSync(p.log, 'utf8').split('\n').filter((l) => l.startsWith('=== ')).slice(-8).map((l) => l.slice(4)); } catch { lastRuns = []; }
  const st = { ...base, host: true, timer: { state: prop.ActiveState || 'unknown', next: prop.NextElapseUSecRealtime || '', last: prop.LastTriggerUSec || '' }, session: session.trim(), lastRuns, lastRun: lastRun(env), seenAt: at };
  try { writeJson(p.status, { at, timer: st.timer, session: st.session, lastRuns }); } catch { /* a read-only shared folder: the answer still stands */ }
  return st;
}

// ------------------------------------------------------------------ Brett's orders: the only way a build is queued here
/** The tag that makes a memory line Brett's order. Upper case, exactly; nothing else authorizes a queue. */
export const ORDER_TAG_RE = /\bBRETT (STANDING )?ORDER\b/;
/** The check-in's own result line for an order (never read as an order, whatever it quotes). */
export const RESULT_TAG = 'ORDER RESULT';
const RESULT_RE = /\bORDER RESULT ([A-Za-z0-9][A-Za-z0-9._-]*): (queued|failed)\b/;
const ID_RE = /^[a-z0-9][a-z0-9._]*(?:-[a-z0-9._]+)+$/; // a build ID: lower case, at least one hyphen
const COND_WORDS = ['when', 'once', 'after', 'if'];
const bare = (tok) => tok.replace(/^[`"'“”‘’([{<*_]+|[`"'“”‘’)\]}>*_.,;:!?]+$/g, '');
const LANDED = Object.freeze(['landed', 'complete']);
const BUILT = Object.freeze(['build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'built', 'landing', ...LANDED]);

/** A condition's words → { text, build, state }: build + state ('landed' | 'built') when it is another build's progress. */
function parseCondition(text) {
  const t = text.replace(/[\s.;,]+$/, '').trim();
  if (!t) return null;
  const toks = t.split(/\s+/).map(bare);
  const build = toks.find((x) => ID_RE.test(x)) || '';
  const state = /\b(lands|landed|merges|merged)\b/i.test(t) ? 'landed' : /\b(built|builds|completes?|completed|finishes|finished|done)\b/i.test(t) ? 'built' : '';
  return { text: t, build: build && state ? build : '', state: build && state ? state : '' };
}

/**
 * The memory file → Brett's orders to queue a build. Only a line tagged BRETT ORDER / BRETT STANDING ORDER counts; any
 * other line (a note, a task, a plan of Claude's own) is ignored. Each order:
 *   { n (line number), raw, text (the words after the tag), standing, build, condition: null | { text, build, state }, done }
 * An order that does not say "queue" with a build ID, or says not to, is not a queue order and is left out. `done`: the
 * line is ticked ([x]) or the file holds the check-in's "ORDER RESULT <build>: queued" line for it.
 */
export function parseOrders(memory) {
  const lines = String(memory ?? '').split('\n');
  const queued = new Set(lines.map((l) => RESULT_RE.exec(l)).filter((m) => m && m[2] === 'queued').map((m) => m[1]));
  const orders = [];
  lines.forEach((raw, i) => {
    const tag = ORDER_TAG_RE.exec(raw);
    if (!tag || raw.includes(RESULT_TAG)) return;
    const text = raw.slice(tag.index + tag[0].length).replace(/^[\s:*_–—-]+/, '').trim();
    const toks = text.split(/\s+/).filter(Boolean);
    const qi = toks.findIndex((x) => /^(re-?)?queue[sd]?$/i.test(bare(x)));
    if (qi < 0) return;
    if (toks.slice(Math.max(0, qi - 3), qi).some((x) => /^(not|never|no|don['’]?t|do(es)?n['’]?t|cannot|can['’]?t|stop)$/i.test(bare(x)))) return;
    const bi = toks.findIndex((x, j) => j > qi && ID_RE.test(bare(x)));
    if (bi < 0) return;
    // the condition: "queue <build> when …", or "when …, queue <build>"
    const after = toks.findIndex((x, j) => j > bi && COND_WORDS.includes(bare(x).toLowerCase()));
    const before = toks.findIndex((x, j) => j < qi && COND_WORDS.includes(bare(x).toLowerCase()));
    const cond = after >= 0 ? toks.slice(after + 1).join(' ') : before >= 0 ? toks.slice(before + 1, qi).join(' ').replace(/[\s,]*(then|please)?$/i, '') : '';
    const build = bare(toks[bi]);
    orders.push({ n: i + 1, raw, text, standing: !!tag[1], build, condition: parseCondition(cond), done: /^\s*(?:[-*+]\s*)?\[[xX]\]/.test(raw) || queued.has(build) });
  });
  return orders;
}

/**
 * The guard. May the check-in queue this build now? Only for an open order of Brett's that names it, with its condition
 * met. → { allow, reason, order, release, say }; reason: 'brett-order' | 'no-order' | 'held' | 'done' | 'condition-not-met'.
 *   build         the build ID
 *   orders        parseOrders(memory)
 *   state         what is known of the build: { held } (a held or stopped build is released only for an order naming it)
 *   conditionMet  true/false, or (condition, order) => true/false; asked only for an order that has a condition
 */
export function queueDecision({ build, orders = [], state = null, conditionMet = false } = {}) {
  const id = String(build ?? '').trim();
  const held = !!(state && (state.held || state.pipeline?.heldAt));
  const mine = (Array.isArray(orders) ? orders : []).filter((o) => o && o.build === id && id);
  if (!mine.length) return { allow: false, reason: held ? 'held' : 'no-order', order: null, release: false, say: held ? `${id} is held or stopped and no order of Brett's names it: it stays stopped.` : `No order of Brett's names ${id || 'that build'}: the check-in never queues a build on its own.` };
  const open = mine.filter((o) => !o.done);
  if (!open.length) return { allow: false, reason: 'done', order: mine[0], release: false, say: `Brett's order for ${id} was already carried out.` };
  const met = (o) => !o.condition || (typeof conditionMet === 'function' ? conditionMet(o.condition, o) === true : conditionMet === true);
  const order = open.find(met);
  if (!order) return { allow: false, reason: 'condition-not-met', order: open[0], release: false, say: `Brett's order for ${id} waits for its condition: ${open[0].condition.text}.` };
  return { allow: true, reason: 'brett-order', order, release: held, say: `Brett ordered it${order.condition ? ` (condition met: ${order.condition.text})` : ''}: ${id} goes to the Queue.` };
}

/** Is the build split and ready to queue (status split, steps there, a model on each)? → { ready, failed, fable, steps, why } */
export function splitReady(b) {
  const status = String(b?.status ?? ''); const steps = Array.isArray(b?.stepList) ? b.stepList : Array.isArray(b?.steps) ? b.steps : [];
  const fable = steps.filter((x) => String(x?.model ?? '').toLowerCase() === 'fable').length;
  const base = { ready: false, failed: false, fable, steps: steps.length };
  if (!b) return { ...base, why: 'not in the builds store yet' };
  if (['failed', 'rejected'].includes(status)) return { ...base, failed: true, why: `it is ${status}` };
  if (!['split', 'pending', 'splitting'].includes(status)) return { ...base, ready: true, why: `already past the split (${status})` };
  if (status === 'splitting' || !steps.length) return { ...base, why: `${status || 'no status'}, ${steps.length} step(s)` };
  if (steps.some((x) => !String(x?.model ?? '').trim())) return { ...base, why: 'a step has no model yet' };
  return { ...base, ready: true, why: `${status}, ${steps.length} step(s), ${fable} on Fable` };
}

const repoOf = (env) => resolve(env.AXF_LOOP_REPO || join(HERE, '..', '..'));
const lastLine = (t) => String(t || '').trim().split('\n').pop() || '';
/**
 * The Pipeline 2 commands the queue path runs, each (buildId, env) → { ok, out, error, json }. queueOnOrder() takes a
 * replacement for any of them (`commands`), which is how the tests run it without a pipeline.
 */
export function pipelineCommands() {
  const node = (env, file, args, timeout) => {
    const r = sh(process.execPath, [join(repoOf(env), ...file), ...args, '--json'], { timeout, cwd: repoOf(env), env: { ...env, AXF_ACTOR: 'brett (order, by the check-in)' } });
    const line = lastLine(r.stdout); let json = null; try { json = JSON.parse(line); } catch { json = null; }
    const ok = !r.error && r.status === 0 && json?.ok !== false;
    return { ok, out: String(json?.say || line).slice(0, 300), error: ok ? '' : String(json?.error || lastLine(r.stderr) || line || r.error?.message || `exit ${r.status}`).slice(0, 300), json };
  };
  const PIPE = ['apps', 'console-web', 'plugins', 'build-orchestrator', 'pipeline.mjs'];
  const TREE = ['apps', 'console-web', 'plugins', 'plan-studio-2', 'tree.mjs'];
  return {
    show: (id, env) => node(env, PIPE, ['show', id], 60e3),                                  // the build as the pipeline sees it
    tree: (id, env) => node(env, TREE, ['build', id], 300e3),                                // send the plan as a build
    split: (id, env) => node(env, PIPE, ['split', id, '--provider', 'claude'], 1500e3),      // design its steps
    release: (id, env) => node(env, PIPE, ['release', id], 120e3),                           // a held build the order names
    queue: (id, env) => node(env, PIPE, ['queue', id], 660e3),
  };
}

/** One alert to Brett's phone through the console's alert hub. AXF_LOOP_NOTIFY_LOG=<file> records it instead (tests). */
export function pushBrett(alert, env = process.env) {
  if (env.AXF_LOOP_NOTIFY_LOG) { appendFileSync(env.AXF_LOOP_NOTIFY_LOG, `${JSON.stringify(alert)}\n`); return { sent: true }; } // axf-data: not data (test sink)
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return { sent: false, why: 'AXF_PIPELINE_CONSOLE=off' };
  const cmd = `curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
  const r = env.AXF_IN_CONSOLE === '1' ? sh('sh', ['-c', cmd], { input: JSON.stringify(alert), timeout: 30e3, env }) : sh('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), timeout: 30e3 });
  const code = String(r.stdout || '').trim();
  return !r.error && r.status === 0 && /^2\d\d$/.test(code) ? { sent: true } : { sent: false, why: code && code !== '000' ? `the console refused it (HTTP ${code})` : 'the console did not answer' };
}

// ------------------------------------------------------------------ a failed check-in is never silent
/** The once-only alert's key: sent the first time a run fails, held while it keeps failing, cleared by a good run. */
export const FAIL_KEY = 'claude-loop-failed';
/** A unit failure (OnFailure=) this soon after a run's own failure record is the same failure, not a new one. */
export const SAME_FAILURE_MS = 15 * 60e3;
const EMPTY_RUN = Object.freeze({ $axf: 'claude-loop-last-run@1', at: null, exit: null, ok: null, reason: null, via: null, failures: 0, failingSince: null, alerted: null, alertError: null });

/** The last check-in launch (read-only): when, its exit code, the last reason, whether the failure alert is out. */
export function lastRun(env = process.env) {
  const doc = readJson(paths(env).lastRun, null);
  return doc && typeof doc === 'object' ? { ...EMPTY_RUN, ...doc } : { ...EMPTY_RUN };
}

/** The phone alert for a failed check-in (pure). Flat meta: the console refuses nested meta. */
export function failAlert({ exit, reason, via = 'run', at }) {
  const why = String(reason || '').trim() || `exit ${exit}`;
  return {
    source: 'pipeline', key: FAIL_KEY, severity: 'error', link: 'view:pipeline',
    title: `Overnight check-in failed (${via === 'unit' ? 'claude-loop.service failed' : `launcher exit ${exit}`})`,
    body: `${why.slice(0, 600)}\nThe repair session did not run. Sent once; the next good run clears it. Details: bash deploy/claude-loop/run.sh status`,
    meta: { kind: 'claude-loop.failed', exit: Number(exit) || 0, via: String(via), at: String(at) },
  };
}

/**
 * Record one check-in outcome and alert Brett once per run of failures.
 *   exit 0     a good run: the record is reset and the failure alert cleared (the next failure alerts again).
 *   exit ≠ 0   a failed run: the first failure in a row sends ONE alert (key claude-loop-failed) with the reason;
 *              later failures only count. An alert the console did not take is tried again on the next failure.
 *   via        'run' (run.sh) or 'unit' (claude-loop-failed.service, OnFailure=): a unit failure right after a run's
 *              own failure record keeps that record's reason and exit, and alerts only when nothing was sent yet.
 * → { record, sent, cleared, why? } (never throws on the alert).
 */
export function recordRun({ exit, reason = '', via = 'run', env = process.env, push = pushBrett, at = new Date().toISOString() } = {}) {
  const p = paths(env); const prev = lastRun(env);
  const code = Number.isInteger(Number(exit)) ? Number(exit) : 1;
  const why = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (code === 0) {
    const record = { ...EMPTY_RUN, at, exit: 0, ok: true, reason: why, via };
    writeJson(p.lastRun, record);
    return { record, sent: false, cleared: prev.ok === false && !!prev.alerted };
  }
  const failingBefore = prev.ok === false;
  const sameFailure = via === 'unit' && failingBefore && Date.parse(at) - Date.parse(prev.at) < SAME_FAILURE_MS;
  const record = sameFailure
    ? { ...prev, unitFailedAt: at }
    : { ...EMPTY_RUN, at, exit: code, ok: false, reason: why || `exit ${code}`, via, failures: failingBefore ? (prev.failures || 0) + 1 : 1, failingSince: failingBefore ? (prev.failingSince || prev.at) : at, alerted: failingBefore ? prev.alerted : null };
  let sent = false; let whyNot = '';
  if (!record.alerted) {
    let r; try { r = push(failAlert({ exit: record.exit, reason: record.reason, via: sameFailure ? record.via : via, at }), env); } catch (e) { r = { sent: false, why: e.message }; }
    sent = r?.sent === true; whyNot = sent ? '' : String(r?.why || 'not sent');
    record.alerted = sent ? at : null; record.alertError = sent ? null : whyNot;
  }
  writeJson(p.lastRun, record);
  return { record, sent, cleared: false, ...(whyNot ? { why: whyNot } : {}) };
}

/** claude-loop.service's result as systemd keeps it (OnFailure= handler): the reason line for recordRun. */
export function unitFailure(env = process.env) {
  const r = sh(env.AXF_SYSTEMCTL || 'systemctl', ['show', 'claude-loop.service', '-p', 'Result,ExecMainStatus']);
  const prop = Object.fromEntries(String(r.stdout || '').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  const exit = Number(prop.ExecMainStatus) || 1;
  return { exit, reason: `claude-loop.service failed (result ${prop.Result || 'unknown'}, exit ${prop.ExecMainStatus || '?'})` };
}

/** One line into the memory file's "## Log" section (the end of the file when it has none). */
function noteInMemory(file, line) {
  let text = ''; try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
  const lines = text.replace(/\n+$/, '').split('\n'); const log = lines.findIndex((l) => /^##\s+Log\b/.test(l));
  let at = lines.length;
  if (log >= 0) { const next = lines.findIndex((l, i) => i > log && /^##\s/.test(l)); at = next >= 0 ? next : lines.length; while (at > log + 1 && !lines[at - 1].trim()) at -= 1; }
  lines.splice(at, 0, line);
  mkdirSync(dirname(file), { recursive: true }); const t = `${file}.${process.pid}.tmp`; writeFileSync(t, `${lines.join('\n').replace(/^\n+/, '')}\n`); renameSync(t, file); // axf-data: not data (the check-in's own memory file, outside the checkout)
}

const easternStamp = (d) => `${d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`;
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * Queue one build because Brett ordered it. Nothing happens without an open order of his that names the build, with its
 * condition met (queueDecision): no command runs, nothing is written, nobody is pushed. With one, through Pipeline 2:
 * send the plan as a build (when it is not in the builds store yet), release it when it is held and the order names it,
 * split it with Claude, wait until it is split with a model on every step, then queue it. The result goes into the
 * memory file as one "ORDER RESULT" line naming the order, and to Brett as one push.
 *   build         the build ID
 *   conditionMet  for a condition in free words: true/false or (condition, order) => bool, i.e. the caller checked it.
 *                 A condition on another build ("when <build> lands / is built") is checked here, live.
 *   commands      replacements for pipelineCommands() entries · push (alert, env) · sleep (ms) · now () => Date
 *   waitMs / pollMs   how long to wait for the split (10 minutes), and how often to look (15 seconds)
 * → { ok, queued, reason, order, steps: [{ step, ok, out }], note, pushed, say }
 */
export function queueOnOrder({ build, conditionMet = false, how = '', env = process.env, commands = {}, push = pushBrett, sleep = sleepSync, now = () => new Date(), waitMs = 600e3, pollMs = 15e3 } = {}) {
  const id = String(build ?? '').trim(); const p = paths(env); const cmds = { ...pipelineCommands(), ...commands };
  let memory = ''; try { memory = readFileSync(p.memory, 'utf8'); } catch { memory = ''; }
  const orders = parseOrders(memory);
  const read = (x) => { try { const r = cmds.show(x, env); return r?.ok ? (r.json?.build ?? null) : null; } catch { return null; } };
  // no order names it: stop before anything is read or run
  if (!orders.some((o) => o.build === id && id)) { const d = queueDecision({ build: id, orders }); return { ok: false, queued: false, reason: d.reason, order: null, steps: [], note: '', pushed: false, say: d.say }; }
  let state = read(id);
  const met = (c, o) => {
    if (c.build && c.state) { const s = String(read(c.build)?.status ?? ''); return (c.state === 'landed' ? LANDED : BUILT).includes(s); }
    return typeof conditionMet === 'function' ? conditionMet(c, o) === true : conditionMet === true;
  };
  const d = queueDecision({ build: id, orders, state, conditionMet: met });
  if (!d.allow) return { ok: false, queued: false, reason: d.reason, order: d.order, steps: [], note: '', pushed: false, say: d.say };

  const steps = []; let error = '';
  const step = (name, fn) => { if (error) return null; let r; try { r = fn() || {}; } catch (e) { r = { ok: false, error: String(e?.message || e).slice(0, 300) }; } steps.push({ step: name, ok: !!r.ok, out: String((r.ok ? r.out : r.error) || '').slice(0, 300) }); if (!r.ok) error = `${name}: ${r.error || r.out || 'failed'}`; return r; };
  if (!state) { step('send', () => cmds.tree(id, env)); if (!error) state = read(id); }
  if (d.release && !error) { step('release', () => cmds.release(id, env)); if (!error) state = read(id); }
  let ready = splitReady(state);
  if (!error && !(ready.ready && String(state?.status) !== 'pending')) step('split', () => cmds.split(id, env));
  step('wait for the split', () => {
    const until = now().getTime() + waitMs;
    for (;;) {
      ready = splitReady(read(id));
      if (ready.ready) return { ok: true, out: ready.why };
      if (ready.failed) return { ok: false, error: ready.why };
      if (now().getTime() >= until) return { ok: false, error: `not split after ${Math.round(waitMs / 60e3)} min (${ready.why})` };
      sleep(pollMs);
    }
  });
  const q = step('queue', () => cmds.queue(id, env));
  const queued = !error;
  const words = d.order.text.replace(/\s+/g, ' ').slice(0, 200);
  const result = queued ? `queued${ready.steps ? ` (${ready.steps} step${ready.steps === 1 ? '' : 's'}, ${ready.fable} on Fable)` : ''}${q?.out ? `: ${q.out}` : ''}` : `failed (${error})`;
  const note = `- ${easternStamp(now())} ${RESULT_TAG} ${id}: ${result}. Brett's ${d.order.standing ? 'standing order' : 'order'} (line ${d.order.n}): "${words}"${d.order.condition ? `. Condition met: ${d.order.condition.text}${how ? ` (${String(how).slice(0, 160)})` : ''}` : ''}${d.release ? '. It was held; the order names it, so it was released' : ''}.`;
  let noted = true; try { noteInMemory(p.memory, note); } catch { noted = false; }
  const alert = { source: 'pipeline', key: `check-in:order:${id}:${now().toISOString()}`, severity: queued ? 'info' : 'error', link: 'view:pipeline',
    title: queued ? `Queued ${id} on your order` : `Could not queue ${id} on your order`,
    body: (queued ? `You said: "${words}". ${d.order.condition ? `The condition is met (${d.order.condition.text}). ` : ''}It is split${ready.steps ? ` into ${ready.steps} step${ready.steps === 1 ? '' : 's'}` : ''} and in the Queue.` : `You said: "${words}". It stopped at ${error}. The check-in tries again on its next run.`).slice(0, 1500),
    meta: { kind: queued ? 'check-in.order-queued' : 'check-in.order-failed', build: id, by: 'check-in' } }; // flat: the console refuses nested meta
  let pushed = false; try { pushed = push(alert, env)?.sent === true; } catch { pushed = false; }
  return { ok: queued, queued, reason: queued ? 'brett-order' : 'failed', order: d.order, steps, note: noted ? note : '', pushed, say: queued ? `${id} is queued on Brett's order.` : `${id} was not queued: ${error}` };
}

function main(argv) {
  // the run record: these take values that may look like anything (a launcher's last line), so they parse their own
  if (argv[0] === 'last-run') return console.log(JSON.stringify(lastRun()));
  if (argv[0] === 'record' || argv[0] === 'unit-failed') {
    const opt = (name) => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? String(argv[i + 1]) : ''; };
    const u = argv[0] === 'unit-failed' ? unitFailure() : null;
    const exit = u ? u.exit : opt('--exit');
    if (!u && !/^\d+$/.test(exit)) { process.exitCode = 2; return console.log(JSON.stringify({ ok: false, error: 'record takes --exit <code> [--reason "…"] [--via run|unit]', code: 'usage' })); }
    const r = recordRun({ exit: Number(exit), reason: u ? u.reason : opt('--reason'), via: u ? 'unit' : (opt('--via') || 'run') });
    return console.log(JSON.stringify({ ok: true, ...r }));
  }
  const json = argv.includes('--json'); const shOut = argv.includes('--sh');
  const bi = argv.indexOf('--by'); const by = (bi >= 0 && argv[bi + 1]) || process.env.AXF_ACTOR || 'cli';
  const mti = argv.indexOf('--met');
  const rest = argv.filter((a, i) => !a.startsWith('--') && !(bi >= 0 && i === bi + 1) && !(mti >= 0 && i === mti + 1));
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
    if (cmd === 'orders') {
      let memory = ''; try { memory = readFileSync(paths().memory, 'utf8'); } catch { memory = ''; }
      const orders = parseOrders(memory);
      return print({ ok: true, orders }, orders.map((o) => `${o.done ? '[done] ' : ''}${o.build}${o.condition ? `  when ${o.condition.text}` : ''}  (${o.standing ? 'standing order' : 'order'}, line ${o.n})`).join('\n') || 'No order of Brett\'s to queue a build.');
    }
    if (cmd === 'follow-order') {
      if (!args[0]) { process.exitCode = 2; return print({ ok: false, error: 'follow-order takes a build ID', code: 'usage' }, 'usage: loop.mjs follow-order <build> [--met "<how the condition was checked>"]'); }
      const mi = argv.indexOf('--met'); const how = mi >= 0 ? String(argv[mi + 1] ?? '') : '';
      const r = queueOnOrder({ build: args[0], conditionMet: mi >= 0 && !!how.trim() && !how.startsWith('--'), how });
      if (!r.ok) process.exitCode = r.reason === 'failed' ? 1 : 3;
      return print(r, r.say);
    }
    if (cmd === 'status') {
      const st = status();
      return print({ ok: true, ...st }, [`check-in: ${st.settings.checkinOn ? 'on' : 'off'} · every ${st.settings.everyMin} min · ${st.settings.claudeModel}${st.settings.claudeAccount ? ` · ${st.settings.claudeAccount}` : ''}`, st.host ? `timer ${st.timer.state}${st.timer.next ? `, next ${st.timer.next}` : ''}` : `seen from the console (host status of ${st.seenAt || 'never'})`, st.session ? `running: ${st.session}` : 'not running now', st.lastRun.at ? `last launch ${st.lastRun.at}: ${st.lastRun.ok ? 'ok' : `FAILED (exit ${st.lastRun.exit}, ${st.lastRun.failures} in a row${st.lastRun.alerted ? ', Brett alerted' : ''}): ${st.lastRun.reason}`}` : 'no launch recorded yet', ...st.lastRuns.slice(-3)].join('\n'));
    }
    process.exitCode = 2; return print({ ok: false, error: `unknown command "${cmd}"`, code: 'usage' }, 'usage: loop.mjs get [key] | set key=value… | on | off | run | status | apply | orders | follow-order <build> [--met how] | last-run | record --exit N [--reason …] | unit-failed   [--json] [--by who]');
  } catch (e) { return refuse(e); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
