/**
 * account-switch.mjs — the host side of account-switch@1 (framework/spec/ACCOUNT-SWITCH.md): a job whose Claude account
 * ran out of credit or hit a usage limit moves to another saved account on the SAME model, or waits for one.
 *
 * The decision is framework/core/account-switch.mjs (pure). This file gathers what it needs and records the answer:
 *   rosterFor(env, now)      the saved accounts as the picker reads them (subscription workers in their order, the
 *                            console's own account, then the API workers), with their models, limits and caps
 *   limitSeen({...}, env)    the ONE place an account is taken out for a credit or usage limit: every caller that sees a
 *                            limit hands it here (the classifier reads it, the limit record keeps it)
 *   switchJob({...}, env)    marks the from-account out until its reset (limitSeen), picks, writes the record → { record, to | wait }
 *   readSwitches(env)        every record of the log
 *   updateSwitch(id, fn)     change one record (a waiting job that resumed or was dropped)
 *   resumeWaiting(env, now)  the retry pass: every waiting job whose account is back resumes (the watchdog's every pass,
 *                            `claude-workers.mjs retry-waiting`, the systems check's Auto fix)
 *   overflowOn / setOverflow the API overflow setting (workers.json `apiOverflow`, default off)
 *   switchAlert / waitAlert  the two phone notifications (claude-accounts notify.json: account-switch-fyi and
 *                            account-wait-alert), sent by switchJob through the console's alert hub (axf.notify@1)
 *
 * `node deploy/claude-workers.mjs switch …` is the command; nothing here starts or stops a job.
 * The log: one file per switch under <projects>/amberx-axf/_data/accounts/switches (AXF_ACCOUNT_SWITCH_DIR), written
 * through framework/core/data-files.mjs: data-store namespace `accounts`, table account_switches (no-json-data@1).
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import * as DF from '../framework/core/data-files.mjs';
import { SCHEMA, WAIT_EXIT, WHYS, filterSwitches, normModel, normSwitchRecord, pickNextAccount, switchId, waitingByModel, waitingOf } from '../framework/core/account-switch.mjs';
import { classify, limitModelOf } from '../framework/core/claude-limit-detect.mjs';
import { editConfig, loadConfig, markLimit, moveClaim, status } from './claude-workers.mjs';
import { NAME_RE } from './worker-routing.mjs';

export { SCHEMA, WAIT_EXIT, filterSwitches, waitingByModel, waitingOf };

const bad = (msg) => Object.assign(new Error(msg), { code: 2 });

// ------------------------------------------------------------------ notifications (axf.notify@1)

/** The alert source both types match on (apps/console-web/plugins/claude-accounts/notify.json). */ // axf-plugin:claude-accounts
export const NOTIFY_SOURCE = 'claude-accounts';
const MODEL_WORD = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const word = (m) => MODEL_WORD[m] || m || '?';
const jobWord = (r) => `${r.jobKind}${r.build ? ` ${r.build}${r.step ? `/${r.step}` : ''}` : ` ${r.job}`}`;
/** account-switch-fyi: a job moved to another account on the same model. Pure. */
export function switchAlert(r) {
  return { source: NOTIFY_SOURCE, key: `claude-accounts:switch:${r.id}`, severity: 'info', link: 'claude-accounts.focus:switches',
    title: `${r.from} → ${r.to}: ${jobWord(r)} carries on (${word(r.model)})`,
    body: str(`${r.from} ${r.why === 'credits' ? 'ran out of credit' : 'hit its usage limit'}${r.resetAt ? ` (back ${r.resetAt})` : ''}. The ${r.jobKind} moved to ${r.to}${r.toKind === 'api' ? ' (an API account: overflow is on)' : ''}, same model (${word(r.model)}).`, 1500),
    meta: { type: 'account-switch-fyi', id: r.id, from: r.from, to: r.to, model: r.model, why: r.why, job: r.job, jobKind: r.jobKind, build: r.build || '' } };
}
/** account-wait-alert: no account has the job's model left; `jobs` = every job now waiting for that model. Pure. */
export function waitAlert(r, jobs = [r]) {
  const n = jobs.length;
  return { source: NOTIFY_SOURCE, key: `claude-accounts:wait:${r.model}:${r.id}`, severity: 'error', link: 'claude-accounts.focus:switches',
    title: `No account has ${word(r.model)} left: ${n} job${n === 1 ? '' : 's'} waiting`,
    body: str(`${r.from} ${r.why === 'credits' ? 'ran out of credit' : 'hit its usage limit'} and no other account has ${word(r.model)} (${r.waitReason || 'limit'}${r.retryAt ? `; the first one is back ${r.retryAt}` : ''}). Waiting: ${jobs.map(jobWord).join(', ')}. They resume by themselves on ${word(r.model)} when an account frees up; the model never changes. To go on now: add or sign in an account with ${word(r.model)}, or turn API overflow on (Claude accounts → Switches).`, 1500),
    meta: { type: 'account-wait-alert', id: r.id, model: r.model, waiting: n, jobs: jobs.map((j) => j.job), reason: r.waitReason || '', retryAt: r.retryAt || '' } };
}
/**
 * Send one alert to the console's alert hub, which the Notifications panel controls (axf.notify@1). Never throws;
 * false = not sent. AXF_ACCOUNT_NOTIFY=off sends nothing; AXF_ACCOUNT_NOTIFY_CMD = a shell command that gets the alert
 * JSON on stdin (tests); else the console container through docker exec + curl (or the console itself, AXF_TOKEN set
 * inside it).
 */
export function postAccountAlert(alert, env = process.env) {
  if (env.AXF_ACCOUNT_NOTIFY === 'off') return false;
  const body = JSON.stringify(alert);
  try {
    if (env.AXF_ACCOUNT_NOTIFY_CMD) { const r = spawnSync('sh', ['-c', env.AXF_ACCOUNT_NOTIFY_CMD], { input: body, timeout: 20e3 }); return !r.error && r.status === 0; }
    const curl = `curl -s -m 10 -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts" >/dev/null`;
    if (env.AXF_IN_CONSOLE === '1') { const r = spawnSync('sh', ['-c', curl], { input: body, timeout: 20e3, env }); return !r.error && r.status === 0; }
    const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
    if (name === 'off') return false;
    const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', curl], { input: body, timeout: 20e3 });
    return !r.error && r.status === 0;
  } catch { return false; }
}
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

/** Where the switch records are kept (data-store-paths.json maps the folder to the `accounts/switches` keys). */
export function switchesDir(env = process.env) {
  if (env.AXF_ACCOUNT_SWITCH_DIR) return env.AXF_ACCOUNT_SWITCH_DIR;
  // a run pointed at its own workers folder (a test, a second host) keeps its log beside it, never in the real one
  if (env.AXF_CLAUDE_WORKERS) return join(env.AXF_CLAUDE_WORKERS, 'switches');
  return join(DF.roots(env).projects, 'amberx-axf', '_data', 'accounts', 'switches');
}
const fileOf = (id, env) => join(switchesDir(env), `${id}.json`);

/** Every record, oldest first. A file that does not read is skipped. */
export function readSwitches(env = process.env) {
  const dir = switchesDir(env);
  const out = [];
  for (const name of DF.listSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try { const r = DF.readJsonSync(join(dir, name), null); if (r && typeof r === 'object' && r.id) out.push(r); } catch { /* unreadable: not a record */ }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
}
export function readSwitch(id, env = process.env) {
  try { const r = DF.readJsonSync(fileOf(id, env), null); return r && typeof r === 'object' ? r : null; } catch { return null; }
}
export function writeSwitch(rec, env = process.env) {
  const r = normSwitchRecord(rec);
  DF.writeJsonSync(fileOf(r.id, env), r);
  return r;
}
/** Read one record, change it, write it. → the new record, or null when there is none. */
export function updateSwitch(id, fn, env = process.env) {
  const cur = readSwitch(id, env);
  if (!cur) return null;
  return writeSwitch(fn({ ...cur }) ?? cur, env);
}

/** The API overflow setting (claudeAccounts.apiOverflow): may a job move to an API account when no subscription is left? */
export const overflowOn = (env = process.env) => loadConfig(env).apiOverflow === true;
export function setOverflow(on, env = process.env) {
  return editConfig((c) => { c.apiOverflow = on === true; }, env).apiOverflow === true;
}

/**
 * The saved accounts as the picker reads them. The one build account (workers.json buildAccount) does not narrow this:
 * it says where builds start, a switch still moves a job off an account that hit its limit. An account Brett took out
 * (Stop worker, an API worker switched off or without a key, the console's own account with "takes jobs" off) is
 * `enabled: false` and never used.
 */
export function rosterFor(env = process.env, now = Date.now(), s = status(env, now)) {
  const cfg = s.config;
  const order = (n) => { const i = cfg.workers.indexOf(n); return i < 0 ? 1e3 : i; };
  const rank = (a) => (a.kind === 'api' ? 3e3 : a.role === 'interactive' ? 2e3 : order(a.name));
  return [...s.accounts].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map((a) => {
    const api = a.kind === 'api';
    const enabled = api ? a.role === 'api-worker' && a.hasKey !== false : a.role === 'worker' || (a.role === 'interactive' && cfg.interactiveTakesJobs);
    // no usage left in a window that is one model's own (seven_day_fable): that model's limit only
    const noUsage = !api && a.usageLeft <= 0 ? { until: a.usage?.resetsAt || '', models: limitModelOf(a.usage?.window) ? [limitModelOf(a.usage?.window)] : [] } : null;
    const limited = a.limited ? { until: a.limited.until, models: a.limited.models ?? [] } : noUsage;
    return { name: a.name, kind: api ? 'api' : 'subscription', label: a.label || '', models: (api ? cfg.api[a.name]?.models : cfg.perAccount[a.name]?.models) ?? [], enabled, limited, capped: api && a.spend?.state === 'capped' };
  });
}

const untilMs = (v) => { if (!v) return 0; const n = /^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v)); return Number.isFinite(n) ? (n < 1e12 && /^\d+$/.test(String(v)) ? n * 1000 : n) : 0; };

/**
 * The job's account hit a limit: bench it, pick the next one with the same model, record it.
 *   job      the job's own id (tmux session, fix session, Autofixer run, split call)   jobKind  build-step | lander-fix | …
 *   from     the account that hit its limit ('active' / 'live' = the console's account)
 *   model    the job's assigned model: the pick has it, the record keeps it
 *   why      credits | usage-limit ('' = read it from `text`)
 *   text     the tail of the run (the reset time and a model-only limit are read from it)
 *   exclude  accounts already tried in this job run        session  the tmux session whose worker claim moves along
 * → { record, to, kind } or { record, wait: { reason, retryAt, detail } }. Throws (code 2) on bad input.
 */
/**
 * The one place an account is taken out for a credit or usage limit (one credit checker, Dec 1 2026). Everything that
 * sees a limit hands it here: the launcher's switch (switchJob below), the watchdogs, the pipeline's account sweep and
 * `claude-workers.mjs limit`. It reads the text with the one classifier (framework/core/claude-limit-detect.mjs) and
 * marks the account out until its reset in the one limit record (claude-workers markLimit), for the model the message
 * names when it names one, else for every model. Text the classifier does not call a limit marks nothing (`why`
 * given by the caller overrides: the caller saw the limit itself).
 * → { marked, kind: credits | usage-limit | none, limit, model, detail }
 */
export function limitSeen({ account = '', text = '', why = '', until = '', by = '' } = {}, env = process.env, now = Date.now()) {
  if (!NAME_RE.test(account)) throw bad(`not an account name: ${account || '(none)'}`);
  const seen = classify(1, text, '', { now });
  const kind = WHYS.includes(why) ? why : seen.kind !== 'none' ? seen.kind : 'none';
  const detail = seen.kind !== 'none' ? seen.match : str(text).split('\n').filter(Boolean).pop() || '';
  if (kind === 'none') return { marked: false, kind, limit: null, model: '', detail, by: str(by, 80) };
  const limit = markLimit(account, { kind: 'usage', text: text || (kind === 'credits' ? 'out of credits' : ''), until: untilMs(until) || (seen.resetAt ? Date.parse(seen.resetAt) : 0), models: seen.model ? [seen.model] : [] }, env, now);
  return { marked: true, kind, limit, model: seen.model || '', detail, by: str(by, 80) };
}

export function switchJob({ job = '', jobKind = 'build-step', build = '', step = '', from = '', model = '', why = '', text = '', until = '', exclude = [], session = '', by = 'launcher' } = {}, env = process.env, now = Date.now()) {
  if (!str(job).trim()) throw bad('switch <job>: the job id is required');
  const want = normModel(model);
  if (!want) throw bad('--model is required: a switch keeps the model the job was assigned');
  const s0 = status(env, now);
  const src = ['active', 'live', ''].includes(from) ? (s0.accounts.find((a) => a.active)?.name ?? '') : from;
  if (!NAME_RE.test(src)) throw bad(`--from: not an account name: ${from || '(none)'}`);
  // the from-account is out until its reset: for the model the message names, else for every model (limitSeen: the
  // one place a limit is read and marked)
  const out = limitSeen({ account: src, text, why, until, by }, env, now);
  const kind = out.kind === 'none' ? '' : out.kind;
  if (!kind) throw bad(`--why is ${WHYS.join(' or ')} (the run's tail shows neither)`);
  const { detail, limit } = out;

  const overflow = overflowOn(env);
  const tried = [...new Set([src, ...exclude.filter((n) => NAME_RE.test(n))])];
  const pick = pickNextAccount(rosterFor(env, now), { model: want, exclude: tried, overflow, now });

  // one waiting record per job: a job that waits again keeps its row (and the time it started waiting)
  const open = waitingOf(readSwitches(env)).find((r) => r.job === job && r.jobKind === jobKind);
  const at = new Date(now).toISOString();
  const base = { $axf: SCHEMA, jobKind, job, build, step, from: src, model: want, why: kind, detail, resetAt: limit.until, overflow, by, session: session || undefined, tried };
  let record;
  if (pick.to) {
    if (open) updateSwitch(open.id, (r) => ({ ...r, outcome: 'resumed', resumedAt: at, resumedOn: pick.to }), env);
    record = writeSwitch({ ...base, id: switchId(at, job, randomBytes(2).toString('hex')), to: pick.to, toKind: pick.kind, at, outcome: 'switched' }, env);
    try { if (session) moveClaim(session, pick.to, env, now); } catch { /* the claim is bookkeeping: the switch stands without it */ }
    const sent = postAccountAlert(switchAlert(record), env);   // account-switch-fyi, one per switch
    return { record, to: pick.to, kind: pick.kind, notified: sent };
  }
  record = writeSwitch({ ...base, id: open?.id ?? switchId(at, job, randomBytes(2).toString('hex')), to: '', at: open?.at ?? at, outcome: 'waiting', waitReason: pick.reason, retryAt: pick.retryAt, waitDetail: pick.detail }, env);
  // account-wait-alert: once when the job starts waiting (a job that waits again keeps its row and sends nothing new)
  const sent = open ? false : postAccountAlert(waitAlert(record, waitingOf(readSwitches(env)).filter((r) => r.model === record.model)), env);
  return { record, wait: { reason: pick.reason, retryAt: pick.retryAt, detail: pick.detail }, notified: sent };
}

/**
 * The retry pass (account-switch@1): every job waiting for an account whose retry time passed and that an account with
 * its model can take again is resumed: its waiting record says resumed on <account> (the record is the hand-back). A
 * build step then goes back out pinned to it (the watchdog's step-failed rule, no attempt charged); a split asks again
 * on the next intake round; a lander fix and the Autofixer carry on through their own loops. Nothing is started,
 * stopped or killed here. `dry` = say what would resume, change nothing.
 * → [{ action: 'resume', id, job, jobKind, build, step, to, model, note }]
 */
export function resumeWaiting(env = process.env, now = Date.now(), { dry = false } = {}) {
  const out = [];
  let roster = null;
  for (const r of waitingOf(readSwitches(env))) {
    if (r.retryAt && Date.parse(r.retryAt) > now) continue;
    roster ??= rosterFor(env, now);
    const pick = pickNextAccount(roster, { model: r.model, exclude: [], overflow: overflowOn(env), now });
    if (!pick.to) continue;
    const at = new Date(now).toISOString();
    if (!dry) updateSwitch(r.id, (x) => ({ ...x, outcome: 'resumed', resumedAt: at, resumedOn: pick.to }), env);
    out.push({ action: 'resume', id: r.id, job: r.job, jobKind: r.jobKind, build: r.build || '', step: r.step || '', to: pick.to, model: r.model,
      note: `${r.jobKind} ${r.job} waited for an account with ${r.model} since ${r.at}: ${dry ? 'would resume' : 'resumed'} on ${pick.to}, same model.` });
  }
  return out;
}
