#!/usr/bin/env node
/**
 * claude-workers.mjs — headless worker accounts (builds multi-account-headless-workers, Nov 7 2026, and
 * workers-api-routing, Nov 8 2026).
 *
 * The console stays on one Claude subscription (the active account, ~/.claude-accounts/.active). Every other saved
 * subscription login is a worker (Brett, Nov 8 2026: "All subscription logins are workers"; Stop worker takes one out),
 * and the console's own account takes headless jobs too, after the workers (setting interactiveTakesJobs, default on).
 * Each job runs on a private copy of its login (deploy/claude-login.mjs), so several subscriptions work at once without
 * touching the console's login. API-key accounts (~/.claude-accounts/<name>/apikey) work only once they are set up as
 * API workers, and only on the jobs a routing rule sends them (they bill per token), under daily and weekly spend caps.
 * Which account takes a job is deploy/worker-routing.mjs (pure; the console runs the same code for its preview).
 *
 *   node deploy/claude-workers.mjs claim --session s [--name n] [--brief f] [--model m] [--priority p] [--exclude a,b]
 *                                       → "run <account> <kind>" | "queue <account> <position>" | "none <why>"
 *   node deploy/claude-workers.mjs release --session s           the job ended (or moved): its claim goes
 *   node deploy/claude-workers.mjs route [--exclude a,b] [--account n]   the account a new job would run on now ('' = none)
 *   node deploy/claude-workers.mjs test [--job '{json}' | --name n --model m --priority p --steps n --type t --profile p]
 *   node deploy/claude-workers.mjs limit <name> --kind usage|auth [--log <file>]   take an account out until it can work again
 *   node deploy/claude-workers.mjs limit <name> --kind usage [--raw <run.jsonl>] [--until <iso|epoch>]   the real reset: the
 *                                       message, the stream's rate_limit_event, or --until; none: 5 h (a weekly limit: a day)
 *   node deploy/claude-workers.mjs usage <name> --raw <run.jsonl>   record the run's last rate_limit_event (usage left)
 *   node deploy/claude-workers.mjs out <name> [--model m]       exit 0 + "out until …" when the account is out (for that model), 1 when it may run
 *   node deploy/claude-workers.mjs hit --log <file> --exit <n>  prints usage or auth when that log ended on one
 *   node deploy/claude-workers.mjs switches [--build b] [--account a] [--since t] [--outcome o] [--json]   the switch log
 *   node deploy/claude-workers.mjs waiting [--json]             jobs waiting for an account with their model (by model)
 *   node deploy/claude-workers.mjs overflow on|off|get [--json]   API overflow (account-switch@1; default off)
 *   node deploy/claude-workers.mjs retry-waiting [--dry] [--json]   the retry pass: resume waiting jobs whose account is back
 *   node deploy/claude-workers.mjs classify --exit <n> [--raw <run.jsonl>] [--log <file>] [--json]   credits | usage-limit | none
 *   node deploy/claude-workers.mjs status [--json]              the account mode and next recheck, then every account: role,
 *                                       kind, limit, running/queued, cost, caps
 *   node deploy/claude-workers.mjs mode [--json]                one | multi, the account Brett picked or named, next recheck
 *   node deploy/claude-workers.mjs alerts [--json]              API accounts near/over a cap or without a key
 *   node deploy/claude-workers.mjs config [--json]              the routing config (defaults filled in)
 *   node deploy/claude-workers.mjs set <key> <value>            interactiveTakesJobs on|off · building N · queue N
 *   node deploy/claude-workers.mjs worker <name> on|off         Make worker / Stop worker (subscription logins)
 *   node deploy/claude-workers.mjs build-account [<name>|off]  the one account every build runs on (none = normal routing)
 *   node deploy/claude-workers.mjs label <name> <text>          a display name (Hulu, Moses X…)
 *   node deploy/claude-workers.mjs api add <name> --label L --daily N --weekly N [--alert 0.8]   an API worker slot
 *   node deploy/claude-workers.mjs api on|off|remove <name>     · api caps <name> --daily N --weekly N (lower only)
 *   node deploy/claude-workers.mjs rule add --json '{rule}' [--at i] · rule update <id> --json '{…}' · rule remove <id>
 *   node deploy/claude-workers.mjs rule move <id> up|down|<index> · rule on|off <id> · rules
 *   node deploy/claude-workers.mjs signin <name> · remove <name> · note <session>
 *   node deploy/claude-workers.mjs switch <job> --from <acct> --model <m> --why credits|usage-limit [--kind build-step|
 *                                       lander-fix|autofixer|split] [--build b] [--step s] [--exclude a,b] [--log f]
 *                                       [--raw f] [--detail text] [--until iso|epoch] [--session s] [--by who] [--json]
 *                                       account-switch@1: the job's account hit a limit. Marks it out until its reset,
 *                                       picks the next account that has the SAME model (subscriptions first; an API
 *                                       account only with overflow on) and writes the switch record. Prints the new
 *                                       account; exit 6 + "wait <reason> <retryAt|-> <why>" when the job must wait.
 *
 * Account mode (rules 33, 72, 82; Brett, Dec 7 2026): `accounts.mode` in the Claude settings document is `one` or
 * `multi` (default multi; read on every call, never stored here). One-account mode: every job runs on the account Brett
 * picked (`accounts.account` there, else workers.json buildAccount, else the console's own account) and no other account
 * takes over. Multi mode routes as before. In both, the account Brett names (claim / route / test --account, else
 * `accounts.account`) is tried first. An account that is out is rechecked every 30 minutes: once a recheck is due the
 * router lets one job try it again (claim stamps `checkedAt`, so one job per half hour); a run that hits the limit
 * again marks it out afresh, a run that ends with usage left clears the limit. AXF_CLAUDE_SETTINGS_FILE points at
 * another settings document (tests).
 *
 * A session may lower a spend cap but never raise or remove one: that is Brett's own click in the console (Settings →
 * Plugins → Claude accounts → Job routing), which writes workers.json itself.
 *
 * claude-workers@1 (workers.json, next to the plugin's seen.json; worker-routing.mjs documents every field).
 * worker-state.json (written here, under worker-state.lock): { limits: { name: { at, until, kind, reason, checkedAt? } },
 * claims: { session: { account, state: run|queue, at } } }. A limit ends by itself at `until`; a claim goes with its
 * session (release, or the tmux session is gone). Neither file holds a credential, and nothing here prints one.
 * Paths: AXF_CLAUDE_WORKERS (folder of the files), AXF_HEADLESS_DIR (events.jsonl and meters), and claude-login.mjs's
 * AXF_CLAUDE_ACCOUNTS / AXF_CLAUDE_SEEN. AXF_WORKERS_ALIVE (comma list) stands in for tmux in tests.
 * Exit 0 ok, 2 bad usage or refused, 6 (switch only) the job must wait for an account.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accounts, paths as loginPaths } from './claude-login.mjs';
import { classify, limitModelOf, parseReset, rateLimitOf, tzOffsetMin } from '../framework/core/claude-limit-detect.mjs';
import { NAME_RE, SCHEMA, alerts as routingAlerts, decide, modelList, normConfig, normJob, normRule, raisedCaps, roster } from './worker-routing.mjs';

export { SCHEMA, parseReset, rateLimitOf, tzOffsetMin };
const HERE = dirname(fileURLToPath(import.meta.url));
const HOUR = 3600e3;
const DAY = 24 * HOUR;
/** No reset time in the message: 5 hours (the shortest subscription window). A dead login gets another try sooner. */
const COOLDOWN = { usage: 5 * HOUR, auth: 10 * 60e3 };
const LIMIT_RE = /hit your (?:weekly |daily |session |5-hour )?limit|usage limit reached|out of credits|credit balance is too low/i;
const AUTH_RE = /invalid api key|please run \/login|oauth token (?:has )?expired|authentication_error|not logged in/i;

/** An account that is out gets another try this often (rule 82). */
export const RECHECK_MS = 30 * 60e3;
export const ACCOUNT_MODES = ['one', 'multi'];

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * What Brett set for accounts in the Claude settings document: { mode: one | multi, account }. `account` is the one he
 * picked (one-account mode) or names to go first (multi mode); '' = none. Anything unreadable = multi, no account.
 */
export function accountsPolicy(env = process.env) {
  const f = env.AXF_CLAUDE_SETTINGS_FILE || join(env.AXHUB_PROJECTS_DIR || '/projects', '_shared', '_data', 'claude', 'settings.json');
  const v = readJson(f)?.values;
  const val = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const mode = String(val['accounts.mode'] ?? '').trim().toLowerCase();
  const account = String(val['accounts.account'] ?? '').trim();
  return { mode: ACCOUNT_MODES.includes(mode) ? mode : 'multi', account: NAME_RE.test(account) ? account : '' };
}

export function paths(env = process.env) {
  const login = loginPaths(env);
  const dir = env.AXF_CLAUDE_WORKERS || dirname(login.seen);
  return { ...login, dir, config: join(dir, 'workers.json'), state: join(dir, 'worker-state.json'), hdir: env.AXF_HEADLESS_DIR || '/var/tmp/axf-headless' };
}

export function loadConfig(env = process.env) {
  return normConfig(readJson(paths(env).config));
}

const atomic = (f, v) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(v, null, 1));
  renameSync(`${f}.${process.pid}.tmp`, f);
};

/** Write the config. A session may never raise or remove a spend cap (`allowRaise` is the console's owner click). */
export function saveConfig(next, env = process.env, { allowRaise = false } = {}) {
  const cfg = normConfig(next);
  const raised = raisedCaps(loadConfig(env), cfg);
  if (raised.length && !allowRaise) throw Object.assign(new Error(`raising a spend cap is Brett's own click in the console (${raised.join('; ')})`), { code: 2 });
  atomic(paths(env).config, cfg);
  return cfg;
}

/** Read the config, change it, write it (under the state lock, so two writers never lose each other's change). */
export function editConfig(fn, env = process.env, opts = {}) {
  return withLock(env, () => { const c = loadConfig(env); const out = fn(c) ?? c; return saveConfig(out, env, opts); });
}

const loadState = (env) => {
  const s = readJson(paths(env).state);
  return { limits: s?.limits && typeof s.limits === 'object' ? s.limits : {}, claims: s?.claims && typeof s.claims === 'object' ? s.claims : {}, usage: s?.usage && typeof s.usage === 'object' ? s.usage : {} };
};
const saveState = (state, env) => atomic(paths(env).state, state);

/** One writer at a time on worker-state.json (claims must never hand the last slot to two jobs). Stale after 10 s. */
export function withLock(env, fn) {
  const f = `${paths(env).state}.lock`;
  mkdirSync(dirname(f), { recursive: true });
  const until = Date.now() + 15_000;
  for (;;) {
    try { closeSync(openSync(f, 'wx')); break; } catch {
      try { if (Date.now() - statSync(f).mtimeMs > 10_000) { rmSync(f, { force: true }); continue; } } catch { continue; }
      if (Date.now() > until) throw Object.assign(new Error('worker state is locked'), { code: 2 });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
  try { return fn(); } finally { rmSync(f, { force: true }); }
}

/** What stopped a run: 'usage', 'auth' or ''. A dead login only counts on a failed exit: a build may print those words. */
export function hitOf(text, exit = 0) {
  if (LIMIT_RE.test(text)) return 'usage';
  return exit !== 0 && AUTH_RE.test(text) ? 'auth' : '';
}

export function markLimit(name, { kind = 'usage', text = '', until: untilAt = 0, models = [] } = {}, env = process.env, now = Date.now()) {
  if (!NAME_RE.test(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  // the real reset (the message, or the stream's rate_limit_event) benches the account until then; no reset in the
  // message: 5 hours, or a day for a weekly limit (Nov 19 2026: a fixed 5 h kept sending builds to an account days from its reset)
  const fromStream = kind === 'usage' ? rateLimitOf(text)?.resetsAt || 0 : 0;
  const parsed = Number(untilAt) > now ? Number(untilAt) : kind === 'usage' ? (parseReset(text, now) || (fromStream > now ? fromStream : 0)) : 0;
  const until = parsed || now + (kind === 'usage' && /weekly|seven_day|7-day/i.test(text) ? DAY : (COOLDOWN[kind] ?? COOLDOWN.usage));
  return withLock(env, () => {
    const state = loadState(env);
    state.limits[name] = { at: new Date(now).toISOString(), until: new Date(until).toISOString(), kind, reason: kind === 'usage' ? (/credit balance|out of credits/i.test(text) ? 'out of API credit' : /weekly|seven_day/i.test(text) ? 'hit its weekly limit' : 'hit its limit') : 'login failed', resetFrom: parsed ? 'message' : 'default' };
    // a limit for one model only (account-switch@1): the account keeps working for its other models
    const only = modelList(models); if (only.length) state.limits[name].models = only;
    saveState(state, env);
    return state.limits[name];
  });
}

/**
 * Usage left per account (pipeline-2@1, Nov 19 2026): every run's last rate_limit_event (deploy/claude-headless.sh, at
 * the end of each run) is kept here: { utilization 0..1 of the fullest window, window, resetsAt, status, at }. A
 * `rejected` status benches the account until its reset at once; the router reads usageLeft = 1 - utilization
 * (until that window resets) and never routes to an account with none left.
 */
export function recordUsage(name, info, env = process.env, now = Date.now()) {
  if (!NAME_RE.test(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  if (!info) return null;
  const rec = { utilization: info.utilization, window: info.window, resetsAt: info.resetsAt ? new Date(info.resetsAt).toISOString() : '', status: info.status, at: new Date(now).toISOString() };
  withLock(env, () => {
    const state = loadState(env); state.usage = { ...(state.usage ?? {}), [name]: rec };
    // a run that ends with usage left after a recheck was due: the account works again, its limit goes (a limit for
    // one model only stays: this run may have been on another model)
    const l = limitOf(state, name, now);
    if (l && l.kind === 'usage' && !l.models?.length && info.status !== 'rejected' && (Number(info.utilization) || 0) < 1 && (l.checkedAt || now >= recheckAtOf(l, now))) delete state.limits[name];
    saveState(state, env);
  });
  // a rejected window benches the account until its reset: for the model the window names (seven_day_fable → Fable
  // only, the account's other models keep running), else for every model
  if (info.status === 'rejected') { const only = limitModelOf(info.window); markLimit(name, { kind: 'usage', until: info.resetsAt, text: info.window, models: only ? [only] : [] }, env, now); }
  return rec;
}
/** 0..1 usage left on an account now (1 = unknown or its window has reset). */
export function usageLeftOf(rec, now = Date.now()) {
  if (!rec || typeof rec !== 'object') return 1;
  if (rec.resetsAt && Date.parse(rec.resetsAt) <= now) return 1;
  return Math.max(0, Math.min(1, 1 - (Number(rec.utilization) || 0)));
}

const limitOf = (state, name, now) => { const l = state.limits[name]; return l && Date.parse(l.until) > now ? l : null; };
/** When an out record ({ at, checkedAt?, until | resetsAt }) is next rechecked: 30 minutes after it was marked or last tried, never past its end. */
function recheckAtOf(rec, now) {
  const base = Date.parse(rec?.checkedAt || rec?.at || '');
  const next = Number.isFinite(base) ? base + RECHECK_MS : now;
  const end = Date.parse(rec?.until || rec?.resetsAt || '');
  return Number.isFinite(end) && end > now ? Math.min(next, end) : next;
}

/** Every line of events.jsonl, oldest first. */
function readEvents(env) {
  let t = ''; try { t = readFileSync(join(paths(env).hdir, 'events.jsonl'), 'utf8'); } catch { return []; }
  return t.split('\n').flatMap((l) => { if (!l.trim()) return []; try { return [JSON.parse(l)]; } catch { return []; } });
}

/** Live tmux sessions; an empty set when no tmux server runs (no session is alive); null only when tmux can't be asked. */
export function liveSessions(run = () => spawnSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8' })) {
  const r = run();
  if (r.error) return null;
  if (r.status === 0) return new Set(String(r.stdout || '').split('\n').filter(Boolean));
  // "no server running on …" / "error connecting to … (No such file or directory)": tmux answers, nothing runs. Treating
  // that as "unknown" counted every unclosed session in events.jsonl as running (stale running counts per account).
  return /no server running|error connecting to/i.test(String(r.stderr || '')) ? new Set() : null;
}

const meterCost = (env, session) => Number(readJson(join(paths(env).hdir, `${session}.meter.json`))?.costUsd) || 0;

/**
 * Per account: { running: [sessions], runs: [{ session, name, agent, model, at, end, exit, costUsd }] }. A run that moved
 * accounts shows on each one with what it cost there: `session-part` records the meter when it leaves an account.
 */
export function ledger(events, { cost = () => 0, alive = null } = {}) {
  const open = new Map(); const out = {};
  const slot = (a) => (out[a] ??= { running: [], runs: [] });
  const close = (s, e, total) => {
    slot(s.account).runs.push({ session: e.session, name: s.name, agent: s.agent, model: s.model, at: s.at, end: e.at, exit: e.exit ?? null, costUsd: +Math.max(0, total - s.base).toFixed(4) });
    return total;
  };
  for (const e of events) {
    if (e.event === 'session-login' && e.account) {
      const was = open.get(e.session);
      open.set(e.session, { account: e.account, name: e.name, agent: e.agent, model: e.model, at: e.at, base: was?.next ?? 0 });
    } else if (e.event === 'session-part' && open.has(e.session)) {
      const s = open.get(e.session); const total = Number(e.costUsd) || 0;
      close(s, e, total); s.next = total;
    } else if (e.event === 'session-end' && open.has(e.session)) {
      close(open.get(e.session), e, Number(e.costUsd) || cost(e.session)); open.delete(e.session);
    }
  }
  for (const [session, s] of open) if (!alive || alive.has(session)) { slot(s.account).running.push(session); slot(s.account).runs.push({ session, name: s.name, agent: s.agent, model: s.model, at: s.at, end: '', exit: null, costUsd: +Math.max(0, cost(session) - s.base).toFixed(4) }); }
  return out;
}

const emailIn = (p, name) => String(readJson(join(p.accounts, name, '.claude.json'))?.oauthAccount?.emailAddress || '');

function aliveSet(env) {
  if (env.AXF_WORKERS_ALIVE !== undefined) return new Set(env.AXF_WORKERS_ALIVE.split(',').filter(Boolean));
  return liveSessions();
}

/** Claims whose session is still there (no tmux to ask = a claim lives 12 hours). */
function liveClaims(state, alive, now) {
  return Object.entries(state.claims).filter(([s, c]) => c && (alive ? alive.has(s) : now - Date.parse(c.at) < 12 * HOUR));
}

/**
 * Drop what no longer holds anything: claims whose tmux session is gone, limits past their end. Nothing is dropped when
 * tmux can't be asked (a claim then lives its 12 hours). Returns { claims: [{ session, account }], limits: [name] }.
 */
export function reap(env = process.env, now = Date.now()) {
  const alive = aliveSet(env);
  return withLock(env, () => {
    const state = loadState(env);
    const claims = alive ? Object.entries(state.claims).filter(([s, c]) => !c || !alive.has(s)).map(([session, c]) => ({ session, account: String(c?.account || '') })) : [];
    const limits = Object.keys(state.limits).filter((n) => !limitOf(state, n, now));
    if (!claims.length && !limits.length) return { claims, limits };
    for (const c of claims) delete state.claims[c.session];
    for (const n of limits) delete state.limits[n];
    saveState(state, env);
    return { claims, limits };
  });
}

/**
 * Every saved account with its role, kind, limit, jobs, cost and spend caps, plus the account mode (`mode`, `oneAccount`,
 * `named`) and the rechecks (`nextRecheck`: the soonest; each row that is out: `recheckAt`, `recheckDue`). In
 * one-account mode `buildAccount` and every row's `buildPick` are the account Brett picked. No credential.
 */
export function status(env = process.env, now = Date.now(), { forSession = '' } = {}) {
  const p = paths(env);
  const cfg = loadConfig(env);
  const state = loadState(env);
  const seen = readJson(p.seen) ?? {};
  const alive = aliveSet(env);
  const led = ledger(readEvents(env), { cost: (s) => meterCost(env, s), alive });
  const claims = liveClaims(state, alive, now);
  const mine = state.claims[forSession];
  const sum = (runs, since) => +runs.filter((r) => now - Date.parse(r.end || r.at) < since).reduce((n, r) => n + r.costUsd, 0).toFixed(2);
  const base = accounts(env).map((a) => {
    const l = led[a.name] ?? { running: [], runs: [] };
    const running = [...new Set([...l.running, ...claims.filter(([s, c]) => c.account === a.name && c.state === 'run').map(([s]) => s)])].filter((s) => s !== forSession);
    // a job asking for a slot sees the jobs queued before it as already holding one, so the oldest waiter goes first
    const queue = claims.filter(([s, c]) => c.account === a.name && c.state === 'queue' && s !== forSession);
    const ahead = queue.filter(([, c]) => !mine || mine.state !== 'queue' || Date.parse(c.at) < Date.parse(mine.at)).length;
    return {
      name: a.name, kind: a.kind === 'api' ? 'api' : 'subscription', active: a.active, hasKey: a.kind === 'api' ? true : undefined,
      email: a.email || emailIn(p, a.name), plan: String(seen?.[a.name]?.plan || ''),
      limited: limitOf(state, a.name, now), usage: state.usage?.[a.name] ?? null, usageLeft: usageLeftOf(state.usage?.[a.name], now), running, ahead, queued: queue.length, runsToday: l.runs.filter((r) => now - Date.parse(r.at) < DAY).length,
      costToday: sum(l.runs, DAY), costWeek: sum(l.runs, 7 * DAY), recent: l.runs.slice(-5).reverse(),
    };
  }).map((a) => {
    // out = a limit on record, or a subscription whose usage window is full; rechecked every 30 minutes until it ends
    const rec = a.limited || (a.kind === 'subscription' && a.usageLeft <= 0 ? a.usage : null);
    const at = rec ? recheckAtOf(rec, now) : 0;
    return { ...a, recheckAt: rec ? new Date(at).toISOString() : '', recheckDue: !!rec && now >= at };
  });
  // API worker slots set up before their key is saved still show (no key yet)
  for (const n of Object.keys(cfg.api)) if (!base.some((a) => a.name === n)) base.push({ name: n, kind: 'api', active: false, hasKey: false, email: '', plan: '', limited: null, usage: null, usageLeft: 1, running: [], ahead: 0, queued: 0, runsToday: 0, costToday: 0, costWeek: 0, recent: [], recheckAt: '', recheckDue: false });
  // one-account mode: the account Brett picked takes everything (his pick in the settings, else the one build account,
  // else the console's own); multi mode: the one build account as before ('' = the normal routing)
  const pol = accountsPolicy(env);
  const subs = base.filter((a) => a.kind === 'subscription');
  const oneAccount = pol.mode === 'one' ? (pol.account || cfg.buildAccount || subs.find((a) => a.active)?.name || '') : '';
  const pick = pol.mode === 'one' ? oneAccount : cfg.buildAccount;
  const ro = roster({ ...cfg, buildAccount: pick }, base);
  // buildPick on every row: the dispatcher reads the rows (or the host's snapshot of them), never workers.json itself
  // buildingSet: the cap was saved (not the built-in default), so it is the one "sessions per account" value (settings-sources@1)
  const rawCfg = readJson(paths(env).config) ?? {};
  const buildingSet = (n) => rawCfg?.limits?.building !== undefined || rawCfg?.perAccount?.[n]?.building !== undefined;
  const rows = base.map((a, i) => ({ ...a, label: ro[i].label, role: ro[i].role, building: ro[i].building, buildingSet: buildingSet(a.name), queue: ro[i].queue, spend: ro[i].spend, takesJobs: ro[i].takesJobs, canRun: ro[i].canRun, why: ro[i].why, buildAccount: ro[i].buildAccount, buildPick: pick }));
  const free = ro.filter((r) => r.kind === 'subscription' && r.takesJobs && !r.limited).length;
  const next = rows.filter((r) => r.recheckAt && r.takesJobs).sort((a, b) => Date.parse(a.recheckAt) - Date.parse(b.recheckAt))[0];
  return { $axf: SCHEMA, workers: rows.filter((r) => r.role === 'worker').map((r) => r.name), free, mode: pol.mode, oneAccount, named: pol.mode === 'multi' ? pol.account : '',
    recheckMinutes: RECHECK_MS / 60e3, nextRecheck: next ? { account: next.name, at: next.recheckAt, due: next.recheckDue } : null,
    buildAccount: pick, config: cfg, accounts: rows, alerts: routingAlerts(cfg, base), at: new Date(now).toISOString() };
}

/**
 * The one account every build runs on ('' / 'off' / 'auto' = none: the normal routing). Only a saved subscription login
 * can be it (an API key bills per token). Takes effect for the next job; running jobs keep their account.
 */
export function setBuildAccount(name, env = process.env) {
  const n = ['', 'off', 'auto', 'none'].includes(String(name ?? '').trim()) ? '' : String(name).trim();
  if (n) {
    if (!NAME_RE.test(n)) throw Object.assign(new Error(`not an account name: ${n}`), { code: 2 });
    const a = accounts(env).find((x) => x.name === n);
    if (!a) throw Object.assign(new Error(`no saved account called ${n}`), { code: 2 });
    if (a.kind === 'api') throw Object.assign(new Error(`${n} is an API key: the one build account is a subscription login`), { code: 2 });
  }
  return editConfig((x) => { x.buildAccount = n; }, env).buildAccount;
}

/**
 * Rows as the router sees them for one job: queued-ahead jobs count as running. An account that is out and due its
 * 30-minute recheck is let through once more (`recheck`: what it was out for).
 */
const routingRows = (s, model = '') => outRows(s, model).map((a) => (a.limited && a.recheckDue ? { ...a, limited: null, recheck: a.limited } : a));
const outRows = (s, model = '') => s.accounts.map((a) => ({ ...a, running: a.running.length + (a.ahead || 0),
  // usage checked before routing: a subscription with no usage left is out until its window resets, whatever the limit list says
  // (a limit for one model only does not hold back a job on another model)
  // a full window that is one model's own (seven_day_fable) is that model's limit only
  limited: (a.limited && !(model && a.limited.models?.length && !a.limited.models.includes(model)) ? a.limited : null) || (a.kind === 'subscription' && a.usageLeft <= 0 && !(model && limitModelOf(a.usage?.window) && limitModelOf(a.usage?.window) !== model) ? { until: a.usage?.resetsAt || '', kind: 'usage', reason: `no usage left (${a.usage?.window || 'window'})`, ...(limitModelOf(a.usage?.window) ? { models: [limitModelOf(a.usage?.window)] } : {}) } : null) }));

/**
 * Where a job would go right now (nothing recorded). One-account mode: the account Brett picked, or nothing. Multi
 * mode: the account he names (`prefer`, else the settings' `accounts.account`) when it can start the job now, else
 * the normal routing. `recheck` on the answer = the account was out and this job is its 30-minute recheck.
 */
export function preview(job = {}, { exclude = [], forSession = '', prefer = '' } = {}, env = process.env, now = Date.now()) {
  const s = status(env, now, { forSession });
  const j = normJob(job);
  const rows = routingRows(s, j.model).filter((a) => !exclude.includes(a.name));
  const cfg = { ...s.config, buildAccount: s.buildAccount };
  let d; let tried = '';
  if (s.mode === 'one' && !s.oneAccount) d = { account: '', label: '', kind: '', state: 'none', rule: '', ruleName: '', position: 0, why: 'one-account mode and no account is picked', job: j, considered: [] };
  else if (!cfg.buildAccount) {
    for (const n of [...new Set([prefer, s.named])].filter((x) => NAME_RE.test(x || ''))) {
      const t = decide({ ...cfg, buildAccount: n }, rows, job);
      if (t.state === 'run') { const { buildAccount: _one, ...rest } = t; d = { ...rest, named: n, why: `${n} is the account Brett named: tried first` }; break; }
      tried += `${n} was tried first (${t.why}); `;
    }
  }
  d ??= decide(cfg, rows, job);
  if (tried) d = { ...d, why: `${tried}${d.why}` };
  const was = d.state === 'run' ? rows.find((a) => a.name === d.account)?.recheck : null;
  if (was) d = { ...d, recheck: true, why: `${d.why} (30-minute recheck: it was out until ${was.until || 'its reset'})` };
  return { ...d, mode: s.mode };
}

/** The account a new job would run on now, or '' (none free). `prefer`: the account Brett named for this job. */
export function route({ exclude = [], prefer = '' } = {}, env = process.env, now = Date.now()) {
  const d = preview({}, { exclude, prefer }, env, now);
  return d.state === 'run' ? d.account : '';
}

/** Decide and record it: the job holds a slot (run) or a place in line (queue) on that account until release. */
export function claim(session, job = {}, { exclude = [], prefer = '' } = {}, env = process.env, now = Date.now()) {
  if (!session) throw Object.assign(new Error('--session is required'), { code: 2 });
  return withLock(env, () => {
    const d = preview(job, { exclude, forSession: session, prefer }, env, now);
    const state = loadState(env);
    // this job is the account's recheck: the next one is 30 minutes from now
    if (d.recheck) for (const rec of [state.limits[d.account], state.usage[d.account]]) if (rec && typeof rec === 'object') rec.checkedAt = new Date(now).toISOString();
    const alive = aliveSet(env);
    state.claims = Object.fromEntries(liveClaims(state, alive, now).filter(([s]) => s !== session));
    if (d.state !== 'none') {
      const was = loadState(env).claims[session];
      const at = was && was.state === 'queue' && was.account === d.account && d.state === 'queue' ? was.at : new Date(now).toISOString();
      state.claims[session] = { account: d.account, state: d.state, at, rule: d.rule || undefined };
      if (d.state === 'queue') d.position = Object.values(state.claims).filter((c) => c.account === d.account && c.state === 'queue' && Date.parse(c.at) <= Date.parse(at)).length;
    }
    saveState(state, env);
    return d;
  });
}

export function release(session, env = process.env) {
  return withLock(env, () => {
    const state = loadState(env);
    const had = !!state.claims[session];
    delete state.claims[session];
    saveState(state, env);
    return had;
  });
}

/** A session's claim follows its job to another account (account-switch@1), so the per-account counts stay right. */
export function moveClaim(session, account, env = process.env, now = Date.now()) {
  if (!session || !NAME_RE.test(account)) return false;
  return withLock(env, () => {
    const state = loadState(env);
    state.claims[session] = { account, state: 'run', at: new Date(now).toISOString(), rule: 'account-switch' };
    saveState(state, env);
    return true;
  });
}

/** Minutes in an estimate: 30, "20 min", "1.5 h". */
const minutesOf = (e) => { const m = /([\d.]+)\s*(h|hour)?/i.exec(String(e ?? '')); return m ? Math.round(Number(m[1]) * (m[2] ? 60 : 1)) || 0 : 0; };

/** The job a launch is, as the rules see it: model, priority, profile, type, and the build's steps / minutes left. */
export async function jobFor({ name = '', brief = '', model = '', priority = '', jobType = '', profile = '' } = {}, env = process.env) {
  const job = { name, model, priority, jobType: jobType || env.AXF_JOB_TYPE || (env.AXF_SURFACE === 'agent-job' ? 'agent-job' : 'build'), profile: profile || env.AXF_BUILD_PROFILE || 'all' };
  try {
    const { resolveBuild } = await import('../framework/core/build-priority.mjs');
    // the builds store itself (builds-store.mjs: the axf-data tables once cut over; Pipeline 2.0, no store.json)
    const store = (await import('../framework/cli/builds-store.mjs')).loadStore();
    let text = ''; try { text = readFileSync(brief, 'utf8'); } catch { /* no brief */ }
    const id = /^\s*(?:build|id)\s*[:=]\s*`?([a-z0-9][a-z0-9-]+)/im.exec(text)?.[1];
    const b = resolveBuild(store?.builds ?? [], id || name.replace(/^axf-/, '').replace(/--.*$/, ''));
    if (b) {
      const left = (b.steps ?? []).filter((x) => !x.done && !x.skip);
      Object.assign(job, { build: b.id, steps: left.length, minutes: left.reduce((n, x) => n + minutesOf(x.estimate), 0) });
      if (!job.priority && b.priority) job.priority = b.priority;
      if (!job.model && left[0]?.model) job.model = left[0].model;
    }
  } catch { /* no store here: the rules see what the launch said */ }
  return normJob(job);
}

/** Sign an account in, in its own folder, so the live login and the console's account are never touched. */
export function signin(name, env = process.env) {
  if (!NAME_RE.test(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  const p = paths(env);
  const dir = join(p.accounts, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const session = `axf-signin-${name}`;
  const script = `export PATH="$HOME/.local/bin:$PATH" CLAUDE_CONFIG_DIR='${dir}'; unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY; claude auth login; read -r -t 300 -p 'Enter closes this. ' _`;
  const r = spawnSync('tmux', ['new-session', '-d', '-s', session, '-x', '160', '-y', '40', 'bash', '-c', script], { encoding: 'utf8' });
  if (r.status !== 0) throw Object.assign(new Error(`could not start ${session}: ${(r.stderr || 'tmux is missing').trim().slice(0, 200)}`), { code: 2 });
  spawnSync('tmux', ['set-option', '-t', session, '@axf_kind', 'signin'], { encoding: 'utf8' });
  return session;
}

/** Move a saved account to .removed/ (restorable by hand). The active account and one with a running job stay. */
export function remove(name, env = process.env, now = Date.now()) {
  if (!NAME_RE.test(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  const p = paths(env);
  const row = status(env, now).accounts.find((a) => a.name === name);
  if (!row && !existsSync(join(p.accounts, name))) throw Object.assign(new Error(`no saved account ${name}`), { code: 2 });
  if (row?.role === 'interactive') throw Object.assign(new Error(`${name} is the console's account: switch first`), { code: 2 });
  if (row?.running.length) throw Object.assign(new Error(`${name} is running ${row.running.join(', ')}`), { code: 2 });
  const shelf = join(p.accounts, '.removed');
  mkdirSync(shelf, { recursive: true, mode: 0o700 });
  const to = join(shelf, `${name}-${new Date(now).toISOString().replace(/[:.]/g, '-')}`);
  renameSync(join(p.accounts, name), to);
  return to;
}

/** One line for the build's notes: what this session ran on and what it cost there. */
export function noteFor(session, env = process.env) {
  const led = ledger(readEvents(env), { cost: (s) => meterCost(env, s) });
  const parts = Object.entries(led).flatMap(([a, l]) => { const c = l.runs.filter((r) => r.session === session); return c.length ? [`${a}: ${c.length} run${c.length > 1 ? 's' : ''}, $${c.reduce((n, r) => n + r.costUsd, 0).toFixed(2)}`] : []; });
  return parts.length ? `Worker accounts: ${parts.join('; ')}` : '';
}

const tail = (f, lines = 40) => { try { return readFileSync(f, 'utf8').split('\n').slice(-lines).join('\n'); } catch { return ''; } };

const ON = new Set(['on', 'true', '1', 'yes']); const OFF = new Set(['off', 'false', '0', 'no']);
const onOff = (v) => { const x = String(v ?? '').toLowerCase(); if (ON.has(x)) return true; if (OFF.has(x)) return false; throw Object.assign(new Error(`on or off, not "${v}"`), { code: 2 }); };
const nameOk = (n) => { if (!NAME_RE.test(n || '')) throw Object.assign(new Error(`not an account name: ${n}`), { code: 2 }); return n; };
const ruleIdx = (c, id) => { const i = c.rules.findIndex((r) => r.id === id); if (i < 0) throw Object.assign(new Error(`no rule ${id} (rules: ${c.rules.map((r) => r.id).join(', ') || 'none'})`), { code: 2 }); return i; };
const parseJson = (t, what) => { try { return JSON.parse(t); } catch { throw Object.assign(new Error(`${what} is not JSON`), { code: 2 }); } };
const usd = (n) => `$${Number(n || 0).toFixed(2)}`;

/** The account mode and the next recheck, in one line. */
export function modeLine(s) {
  const who = s.mode === 'one' ? `one account: ${s.oneAccount || 'none picked'}` : `multi account${s.buildAccount ? ` · ${s.buildAccount} takes every build` : s.named ? ` · ${s.named} first` : ''}`;
  const n = s.nextRecheck;
  return `mode        ${who} · ${n ? `next recheck ${n.account} ${n.due ? 'due now' : n.at}` : 'no account is out'} (every ${s.recheckMinutes} min)`;
}

/** The mode line, then one line per account, for people. */
export function statusLines(s) {
  return [modeLine(s), ...accountLines(s)];
}
const accountLines = (s) => {
  return s.accounts.map((a) => {
    const lim = a.limited ? ` · out until ${a.limited.until}${a.recheckAt ? ` · recheck ${a.recheckDue ? 'due now' : a.recheckAt}` : ''}` : a.recheckAt ? ` · no usage left · recheck ${a.recheckDue ? 'due now' : a.recheckAt}` : '';
    const cap = a.spend ? ` · caps ${a.spend.dayCap ? usd(a.spend.dayCap) : 'none'}/day ${a.spend.weekCap ? usd(a.spend.weekCap) : 'none'}/week${a.spend.state !== 'ok' ? ` (${a.spend.state})` : ''}` : '';
    return `${a.role.padEnd(11)} ${a.name}${a.label ? ` "${a.label}"` : ''}${a.email ? ` (${a.email})` : ''}${lim} · ${a.running.length}/${a.building} running · ${a.queued}/${a.queue} queued · ${usd(a.costToday)} today · ${usd(a.costWeek)} week${cap}${a.why && !a.limited ? ` · ${a.why}` : ''}`;
  });
};

const decisionLine = (d) => `${d.state === 'run' ? `→ ${d.account}${d.label ? ` "${d.label}"` : ''} (${d.kind})` : d.state === 'queue' ? `→ waits for ${d.account} (position ${d.position})` : '→ no account'}: ${d.why}`;

const main = async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (n, d = '') => { const i = rest.indexOf(`--${n}`); return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1] : d; };
  const has = (n) => rest.includes(`--${n}`);
  const json = has('json') && !['rule', 'test'].includes(cmd);
  const out = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const jobArgs = async () => {
    if (flag('job')) return normJob(parseJson(flag('job'), '--job'));
    const j = await jobFor({ name: flag('name'), brief: flag('brief'), model: flag('model'), priority: flag('priority'), jobType: flag('type'), profile: flag('profile') });
    if (flag('steps')) j.steps = Number(flag('steps')) || 0;
    if (flag('minutes')) j.minutes = Number(flag('minutes')) || 0;
    return j;
  };
  const exclude = flag('exclude').split(',').filter(Boolean);
  const prefer = NAME_RE.test(flag('account')) ? flag('account') : '';
  try {
    if (cmd === 'route') console.log(route({ exclude, prefer }));
    else if (cmd === 'claim') {
      const d = claim(flag('session'), await jobArgs(), { exclude, prefer });
      console.log(d.state === 'run' ? `run ${d.account} ${d.kind}` : d.state === 'queue' ? `queue ${d.account} ${d.position}` : `none ${d.why}`);
      if (has('why')) console.error(decisionLine(d));
    } else if (cmd === 'release') out({ released: release(flag('session')) }, 'released');
    else if (cmd === 'test' || cmd === 'preview') {
      const d = preview(await jobArgs(), { exclude, prefer });
      if (rest.includes('--json')) console.log(JSON.stringify(d));
      else { console.log(decisionLine(d)); for (const c of d.considered) console.log(`  ${c.match ? '✓' : '·'} ${c.name}: ${c.why}`); }
    } else if (cmd === 'hit') console.log(hitOf(tail(flag('log')), Number(flag('exit', '0'))));
    else if (cmd === 'classify') {
      // account-switch@1: credits | usage-limit | none. The run's stream (--raw) is read when there is one: only the
      // CLI's own lines count there; the plain log is the fallback.
      const rawTail = flag('raw') ? tail(flag('raw'), 400) : '';
      const c = classify(Number(flag('exit', '0')), rawTail.trim() ? rawTail : tail(flag('log')), flag('stderr') ? tail(flag('stderr')) : '');
      out(c, c.kind);
    }
    else if (cmd === 'limit') {
      const kind = flag('kind', 'usage'); const raw = flag('raw') ? tail(flag('raw'), 400) : '';
      const until = flag('until') ? (/^\d+$/.test(flag('until')) ? (Number(flag('until')) < 1e12 ? Number(flag('until')) * 1000 : Number(flag('until'))) : Date.parse(flag('until'))) : 0;
      // a dead login is this module's own record; a usage limit goes through the one credit checker (account-switch.mjs
      // limitSeen: the classifier reads the text, a model-only limit keeps the account's other models working)
      const text = `${tail(flag('log'))}\n${raw}`;
      const l = kind === 'usage' ? (await import('./account-switch.mjs')).limitSeen({ account: rest[0], text, why: 'usage-limit', until: until ? new Date(until).toISOString() : '', by: 'cli' }).limit : markLimit(rest[0], { kind, text, until });
      console.log(`${rest[0]} out until ${l.until} (${l.reason}${l.resetFrom === 'default' ? ', no reset in the message' : ''})`);
    } else if (cmd === 'usage') {
      // the run's last rate_limit_event → usage left on that account (a rejected one benches it until the reset)
      const info = rateLimitOf(tail(flag('raw'), 400)); const r = info ? recordUsage(rest[0], info) : null;
      out(r, r ? `${rest[0]}: ${Math.round((1 - r.utilization) * 100)}% left of its ${r.window || 'window'}${r.resetsAt ? ` (resets ${r.resetsAt})` : ''}${r.status === 'rejected' ? ': out until the reset' : ''}` : `${rest[0]}: no rate_limit_event in that run`);
    } else if (cmd === 'out') {
      // is this account marked out (limit, or no usage left)? exit 0 + "out until …" when it is, 1 when it may run
      // --model m: out for THAT model? (a limit for another model only does not count: the account is never benched as a whole)
      const forModel = modelList([flag('model', '')])[0] || '';
      // an account due its 30-minute recheck may run: that run is the recheck
      const row = routingRows(status(), forModel).find((a) => a.name === rest[0]);
      if (row?.limited && !(forModel === '' && row.limited.models?.length)) console.log(`out until ${row.limited.until || 'its reset'} (${row.limited.reason || 'limited'})`); else process.exitCode = 1;
    }
    else if (cmd === 'status') { const s = status(); out(s, statusLines(s).join('\n')); }
    else if (cmd === 'mode') { const s = status(); out({ mode: s.mode, oneAccount: s.oneAccount, named: s.named, buildAccount: s.buildAccount, recheckMinutes: s.recheckMinutes, nextRecheck: s.nextRecheck }, modeLine(s)); }
    else if (cmd === 'alerts') { const a = status().alerts; out(a, a.map((x) => `${x.level} ${x.text}`).join('\n') || 'no alerts'); }
    else if (cmd === 'config' || cmd === 'rules') {
      const c = loadConfig();
      if (cmd === 'rules') out(c.rules, c.rules.map((r, i) => `${i + 1}. ${r.enabled ? 'on ' : 'off'} ${r.id} → ${r.to}${r.accounts.length ? ` (${r.accounts.join(', ')})` : ''} · ${JSON.stringify(r.when)}`).join('\n') || 'no rules: API accounts take nothing');
      else out(c, JSON.stringify(c, null, 1));
    } else if (cmd === 'set') {
      const [key, val] = rest;
      const c = editConfig((x) => {
        if (key === 'interactiveTakesJobs' || key === 'interactive') x.interactiveTakesJobs = onOff(val);
        else if (key === 'building' || key === 'queue') x.limits[key] = Number(val);
        else throw Object.assign(new Error('set interactiveTakesJobs on|off | building N | queue N'), { code: 2 });
      });
      out(c, `interactive takes jobs: ${c.interactiveTakesJobs ? 'on' : 'off'} · building ${c.limits.building} · queue ${c.limits.queue}`);
    } else if (cmd === 'worker') {
      const n = nameOk(rest[0]); const on = onOff(rest[1] ?? 'on');
      const row = status().accounts.find((a) => a.name === n);
      if (row?.kind === 'api') throw Object.assign(new Error(`${n} is an API key: use "api on|off ${n}"`), { code: 2 });
      editConfig((x) => { x.excluded = on ? x.excluded.filter((y) => y !== n) : [...x.excluded, n]; if (on && !x.workers.includes(n)) x.workers.push(n); });
      out({ name: n, worker: on }, on ? `${n} takes headless jobs` : `${n} no longer takes headless jobs`);
    } else if (cmd === 'build-account' || cmd === 'only') {
      // read: the account that takes every build now (one-account mode: Brett's pick there); write: workers.json buildAccount
      const n = rest[0] === undefined ? status().buildAccount : setBuildAccount(rest[0]);
      out({ buildAccount: n }, rest[0] === undefined ? (n || 'off') : n ? `${n} takes every build from the next one on; every other account is off for builds` : 'one build account off: builds go to every worker again');
    } else if (cmd === 'label') {
      const n = nameOk(rest[0]); const label = rest.slice(1).join(' ').trim();
      editConfig((x) => { if (x.api[n]) x.api[n].label = label; else { x.perAccount[n] = { ...(x.perAccount[n] ?? {}), label }; } });
      out({ name: n, label }, `${n} is shown as "${label}"`);
    } else if (cmd === 'api') {
      const [op, n0] = rest; const n = nameOk(n0);
      const c = editConfig((x) => {
        if (op === 'add') x.api[n] = { label: flag('label', x.api[n]?.label || n), enabled: true, dailyCapUsd: Number(flag('daily', '0')), weeklyCapUsd: Number(flag('weekly', '0')), alertAt: Number(flag('alert', '0.8')) };
        else if (op === 'on' || op === 'off') { if (!x.api[n]) throw Object.assign(new Error(`${n} is not an API worker (api add first)`), { code: 2 }); x.api[n].enabled = op === 'on'; }
        else if (op === 'remove') delete x.api[n];
        else if (op === 'caps') { if (!x.api[n]) throw Object.assign(new Error(`${n} is not an API worker`), { code: 2 }); if (flag('daily')) x.api[n].dailyCapUsd = Number(flag('daily')); if (flag('weekly')) x.api[n].weeklyCapUsd = Number(flag('weekly')); if (flag('alert')) x.api[n].alertAt = Number(flag('alert')); }
        else throw Object.assign(new Error('api add|on|off|remove|caps <name>'), { code: 2 });
      });
      out(c.api[n] ?? null, c.api[n] ? `${n}: ${c.api[n].enabled ? 'on' : 'off'} · ${usd(c.api[n].dailyCapUsd)}/day · ${usd(c.api[n].weeklyCapUsd)}/week` : `${n} is no longer an API worker`);
    } else if (cmd === 'rule') {
      const [op, id] = rest;
      const c = editConfig((x) => {
        if (op === 'add') { const r = normRule(parseJson(flag('json'), '--json'), x.rules.length); const at = flag('at') === '' ? x.rules.length : Number(flag('at')); x.rules.splice(Math.max(0, Math.min(x.rules.length, at)), 0, r); }
        else if (op === 'update') { const i = ruleIdx(x, id); const p = parseJson(flag('json'), '--json'); x.rules[i] = normRule({ ...x.rules[i], ...p, when: { ...x.rules[i].when, ...(p.when ?? {}) }, id }, i); }
        else if (op === 'remove') x.rules.splice(ruleIdx(x, id), 1);
        else if (op === 'on' || op === 'off' || op === 'enable' || op === 'disable') x.rules[ruleIdx(x, id)].enabled = op === 'on' || op === 'enable';
        else if (op === 'move') { const i = ruleIdx(x, id); const to = rest[2] === 'up' ? i - 1 : rest[2] === 'down' ? i + 1 : Number(rest[2]) - 1; const [r] = x.rules.splice(i, 1); x.rules.splice(Math.max(0, Math.min(x.rules.length, Number.isFinite(to) ? to : i)), 0, r); }
        else throw Object.assign(new Error('rule add|update|remove|move|on|off'), { code: 2 });
      });
      if (rest.includes('--json') && op !== 'add' && op !== 'update') console.log(JSON.stringify(c.rules));
      else console.log(c.rules.map((r, i) => `${i + 1}. ${r.enabled ? 'on ' : 'off'} ${r.id} → ${r.to}`).join('\n') || 'no rules');
    } else if (cmd === 'signin') console.log(`started ${signin(rest[0])}: finish the sign-in in the console's Terminal`);
    else if (cmd === 'remove') console.log(`set aside in ${remove(rest[0])}`);
    else if (cmd === 'switch') {
      const SW = await import('./account-switch.mjs');
      const text = [flag('detail'), flag('log') ? tail(flag('log')) : '', flag('raw') ? tail(flag('raw'), 400) : ''].filter(Boolean).join('\n');
      const r = await SW.switchJob({ job: rest[0] && !rest[0].startsWith('--') ? rest[0] : '', jobKind: flag('kind', 'build-step'), build: flag('build'), step: flag('step'), from: flag('from'), model: flag('model'),
        why: flag('why'), text, until: flag('until'), exclude, session: flag('session'), by: flag('by', 'launcher') });
      if (r.to) out(r.record, r.to);
      else { out(r.record, `wait ${r.wait.reason} ${r.wait.retryAt || '-'} ${r.wait.detail}`); process.exitCode = SW.WAIT_EXIT; }
    }
    else if (cmd === 'switches' || cmd === 'waiting') {
      // account-switch@1: the switch log (newest first; --build, --account, --since) or the jobs waiting for an account
      const SW = await import('./account-switch.mjs');
      const all = SW.readSwitches();
      if (cmd === 'waiting') {
        const w = SW.waitingOf(all); const byModel = SW.waitingByModel(all);
        out({ waiting: w, byModel }, w.length ? w.map((r) => `${r.at}  ${r.jobKind} ${r.job}${r.build ? ` (${r.build}${r.step ? `/${r.step}` : ''})` : ''}  waits for ${r.model}: ${r.waitReason}${r.retryAt ? ` until ${r.retryAt}` : ''}`).join('\n') : 'no job is waiting for an account');
      } else {
        const r = SW.filterSwitches(all, { build: flag('build'), account: flag('account'), since: flag('since'), outcome: flag('outcome') }).slice(0, Math.max(1, Number(flag('limit', '200')) || 200));
        out({ switches: r }, r.length ? r.map((x) => `${x.at}  ${x.from} → ${x.to || '(waiting)'}  ${x.model}  ${x.why}  ${x.jobKind} ${x.job}${x.build ? ` (${x.build})` : ''}  ${x.outcome}`).join('\n') : 'no switches');
      }
    }
    else if (cmd === 'overflow') {
      // account-switch@1: the API overflow setting (claudeAccounts.apiOverflow, workers.json apiOverflow; default off)
      const SW = await import('./account-switch.mjs');
      const want = rest.find((a) => !a.startsWith('--')) || 'get';
      if (!['on', 'off', 'get'].includes(want)) { console.error('usage: claude-workers.mjs overflow on|off|get [--json]'); process.exit(2); }
      const on = want === 'get' ? SW.overflowOn() : SW.setOverflow(want === 'on');
      out({ apiOverflow: on }, `API overflow ${on ? 'on: a job with no subscription left for its model may move to an API account' : 'off: a job with no subscription left for its model waits for one'}`);
    }
    else if (cmd === 'retry-waiting') {
      const SW = await import('./account-switch.mjs');
      const r = SW.resumeWaiting(process.env, Date.now(), { dry: rest.includes('--dry') });
      out({ resumed: r }, r.length ? r.map((x) => x.note).join('\n') : 'nothing to resume: no waiting job has an account with its model back yet');
    }
    else if (cmd === 'note') console.log(noteFor(rest[0]));
    else { console.error('usage: claude-workers.mjs claim|release|route|test|status|mode|alerts|config|rules|set|worker|build-account|label|api|rule|limit|hit|signin|remove|note|switch|switches|waiting|retry-waiting|overflow (see the header)'); process.exit(2); }
  } catch (e) { console.error(`claude-workers: ${e.message}`); process.exit(2); }
};
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
