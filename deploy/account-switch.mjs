/**
 * account-switch.mjs — the host side of account-switch@1 (framework/spec/ACCOUNT-SWITCH.md): a job whose Claude account
 * ran out of credit or hit a usage limit moves to another saved account on the SAME model, or waits for one.
 *
 * The decision is framework/core/account-switch.mjs (pure). This file gathers what it needs and records the answer:
 *   rosterFor(env, now)      the saved accounts as the picker reads them (subscription workers in their order, the
 *                            console's own account, then the API workers), with their models, limits and caps
 *   switchJob({...}, env)    marks the from-account out until its reset, picks, writes the record → { record, to | wait }
 *   readSwitches(env)        every record of the log
 *   updateSwitch(id, fn)     change one record (a waiting job that resumed or was dropped)
 *   overflowOn / setOverflow the API overflow setting (workers.json `apiOverflow`, default off)
 *
 * `node deploy/claude-workers.mjs switch …` is the command; nothing here starts or stops a job.
 * The log: one file per switch under <projects>/amberx-axf/_data/accounts/switches (AXF_ACCOUNT_SWITCH_DIR), written
 * through framework/core/data-files.mjs: data-store namespace `accounts`, table account_switches (no-json-data@1).
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import * as DF from '../framework/core/data-files.mjs';
import { SCHEMA, WAIT_EXIT, WHYS, filterSwitches, normModel, normSwitchRecord, pickNextAccount, switchId, waitingByModel, waitingOf } from '../framework/core/account-switch.mjs';
import { classify } from '../framework/core/claude-limit-detect.mjs';
import { editConfig, loadConfig, markLimit, moveClaim, status } from './claude-workers.mjs';
import { NAME_RE } from './worker-routing.mjs';

export { SCHEMA, WAIT_EXIT, filterSwitches, waitingByModel, waitingOf };

const bad = (msg) => Object.assign(new Error(msg), { code: 2 });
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
    const noUsage = !api && a.usageLeft <= 0 ? { until: a.usage?.resetsAt || '' } : null;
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
export function switchJob({ job = '', jobKind = 'build-step', build = '', step = '', from = '', model = '', why = '', text = '', until = '', exclude = [], session = '', by = 'launcher' } = {}, env = process.env, now = Date.now()) {
  if (!str(job).trim()) throw bad('switch <job>: the job id is required');
  const want = normModel(model);
  if (!want) throw bad('--model is required: a switch keeps the model the job was assigned');
  const s0 = status(env, now);
  const src = ['active', 'live', ''].includes(from) ? (s0.accounts.find((a) => a.active)?.name ?? '') : from;
  if (!NAME_RE.test(src)) throw bad(`--from: not an account name: ${from || '(none)'}`);
  const seen = classify(1, text, '', { now });
  const kind = WHYS.includes(why) ? why : seen.kind !== 'none' ? seen.kind : '';
  if (!kind) throw bad(`--why is ${WHYS.join(' or ')} (the run's tail shows neither)`);
  const detail = seen.kind !== 'none' ? seen.match : str(text).split('\n').filter(Boolean).pop() || '';

  // the from-account is out until its reset: for the model the message names, else for every model
  const limit = markLimit(src, { kind: 'usage', text: text || (kind === 'credits' ? 'out of credits' : ''), until: untilMs(until) || (seen.resetAt ? Date.parse(seen.resetAt) : 0), models: seen.model ? [seen.model] : [] }, env, now);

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
    return { record, to: pick.to, kind: pick.kind };
  }
  record = writeSwitch({ ...base, id: open?.id ?? switchId(at, job, randomBytes(2).toString('hex')), to: '', at: open?.at ?? at, outcome: 'waiting', waitReason: pick.reason, retryAt: pick.retryAt, waitDetail: pick.detail }, env);
  return { record, wait: { reason: pick.reason, retryAt: pick.retryAt, detail: pick.detail } };
}
