/**
 * account-switch@1 — which Claude account a job moves to when its account runs out of credit or hits a usage limit.
 * Pure: no IO, no clock, no network. Spec framework/spec/ACCOUNT-SWITCH.md.
 *
 * The contract:
 *   pickNextAccount(accounts, { model, exclude, overflow, now })
 *                                → { to, kind } | { wait: true, reason, retryAt, detail }
 *   considerAccounts(accounts, opts)  one row per account: { name, kind, ok, skip } (why each was or was not usable)
 *   normSwitchRecord(rec)        → the stored record (framework/schemas/account-switch.json)
 *   switchId(at, job, salt)      → the record id
 *   waitingOf(records)           → the records still waiting, oldest first
 *   waitingByModel(records)      → [{ model, jobs, since, retryAt, ids }], one row per model with waiting jobs
 *   filterSwitches(records, { build, account, since, outcome })  the read API's filters
 *
 * The model rule: the job keeps the model it was assigned. pickNextAccount has no way to return an account without
 * that model, and nothing here ever rewrites `model`. No account with the model = the job waits.
 *
 * The order: subscription accounts first, in the order the host lists them; an API account only when `overflow` is on
 * and no subscription is left. An account is skipped when it is excluded (already tried), switched off, lacks the
 * model, is on its limit for the model, or (API) is over a spend cap.
 *
 * An account: { name, kind: 'subscription' | 'api', models?: [model] (missing or empty = every model),
 *               enabled?: boolean (default true), limited?: null | { until, models? }, capped?: boolean }.
 */

export const SCHEMA = 'account-switch@1';
/** Open word lists: a new value is added here, to the schema's examples and to the spec. */
export const JOB_KINDS = Object.freeze(['build-step', 'lander-fix', 'autofixer', 'split']);
export const WHYS = Object.freeze(['credits', 'usage-limit']);
export const OUTCOMES = Object.freeze(['switched', 'waiting', 'resumed', 'dropped']);
export const WAIT_REASONS = Object.freeze(['no-accounts', 'all-tried', 'model-unavailable', 'api-only', 'all-limited']);
export const DECIDERS = Object.freeze(['launcher', 'watchdog', 'lander', 'autofixer', 'pipeline', 'retry', 'cli']);
/** Why an account was skipped, in the order the checks run. */
export const SKIPS = Object.freeze(['excluded', 'disabled', 'no-model', 'limited', 'api-overflow-off', 'capped']);
/** The exit code of `claude-workers.mjs switch` when the job must wait. */
export const WAIT_EXIT = 6;

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const WORD_RE = /^[a-z][a-z0-9-]{0,39}$/;
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const list = (v) => (Array.isArray(v) ? v : []);
const word = (v, fallback = '') => { const s = str(v, 40).trim().toLowerCase(); return WORD_RE.test(s) ? s : fallback; };
const acct = (v) => { const s = str(v, 32).trim(); return NAME_RE.test(s) ? s : ''; };
const ms = (v) => { if (typeof v === 'number') return Number.isFinite(v) ? v : NaN; const t = Date.parse(str(v, 40)); return Number.isFinite(t) ? t : NaN; };
const iso = (v) => { const t = ms(v); return Number.isFinite(t) && v !== '' && v != null ? new Date(t).toISOString() : ''; };

/** Model words → the policy's name (`fable`, `opus`; Sonnet and Haiku run as Opus). Unknown words stay as written. */
export function normModel(m) {
  const s = str(m, 60).trim().toLowerCase();
  if (!s) return '';
  if (s.includes('fable')) return 'fable';
  if (/opus|sonnet|haiku/.test(s)) return 'opus';
  return s.replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 40);
}

const models = (v) => [...new Set(list(v).map(normModel).filter(Boolean))];

/** An account as the picker reads it. A name that is not an account name is dropped (null). */
export function normAccount(a) {
  const name = acct(a?.name);
  if (!name) return null;
  const l = a?.limited && typeof a.limited === 'object' ? a.limited : null;
  return {
    name, kind: a?.kind === 'api' ? 'api' : 'subscription', models: models(a?.models), enabled: a?.enabled !== false,
    limited: l ? { until: iso(l.until), models: models(l.models) } : null, capped: a?.capped === true,
  };
}

/** Can this account run the model at all (its plan or key has it)? */
export const hasModel = (a, model) => !a.models.length || a.models.includes(model);
/** Is it on its limit for the model at `now`? A limit without a readable end time counts until it is cleared. */
export function limitedFor(a, model, now) {
  const l = a.limited;
  if (!l) return false;
  if (l.models.length && !l.models.includes(model)) return false;
  const until = ms(l.until);
  return !Number.isFinite(until) || until > now;
}

/**
 * Model-scoped limits (Dec 1 2026): does this limit record hold back a job on `model` at `now`? A limit that names its
 * models (`models: ['fable']`) holds back only those; the account keeps running every other model and is never benched
 * as a whole. A limit with no models is the whole account's. Shape-tolerant (the workers' record, a roster row's, the
 * pipeline's): { until, models? } | null. Every account picker asks this one function.
 */
export function limitHolds(limited, model = '', now = Date.now()) {
  const l = limited && typeof limited === 'object' ? limited : null;
  if (!l) return false;
  const only = models(l.models); const want = normModel(model);
  if (only.length && want && !only.includes(want)) return false;
  const until = ms(l.until);
  return !Number.isFinite(until) || until > (Number.isFinite(now) ? now : Date.now());
}
/** Is the limit for some models only (the account as a whole still works)? */
export const limitScoped = (limited) => !!limited && typeof limited === 'object' && models(limited.models).length > 0;

/** One row per account, in roster order: usable for this job, or the first reason it is not. */
export function considerAccounts(accounts, { model = '', exclude = [], overflow = false, now = 0 } = {}) {
  const want = normModel(model);
  const tried = new Set(list(exclude).map(acct).filter(Boolean));
  const at = ms(now);
  const seen = new Set();
  const rows = [];
  for (const raw of list(accounts)) {
    const a = normAccount(raw);
    if (!a || seen.has(a.name)) continue;
    seen.add(a.name);
    let skip = '';
    if (tried.has(a.name)) skip = 'excluded';
    else if (!a.enabled) skip = 'disabled';
    else if (!want || !hasModel(a, want)) skip = 'no-model';
    else if (limitedFor(a, want, Number.isFinite(at) ? at : 0)) skip = 'limited';
    else if (a.kind === 'api' && overflow !== true) skip = 'api-overflow-off';
    else if (a.kind === 'api' && a.capped) skip = 'capped';
    // `until`: when its limit for this model ends, whatever the skip (an excluded from-account frees up too)
    const onLimit = a.enabled && !!want && hasModel(a, want) && limitedFor(a, want, Number.isFinite(at) ? at : 0);
    rows.push({ name: a.name, kind: a.kind, ok: !skip, skip, until: onLimit ? a.limited.until : '' });
  }
  return rows;
}

/**
 * The account the job moves to, or why it must wait.
 *   → { to, kind }                             an account that has the job's model and may be used now
 *   → { wait: true, reason, retryAt, detail }  nothing is left (reason: WAIT_REASONS)
 * `overflow` must be exactly true for an API account to be offered.
 */
export function pickNextAccount(accounts, { model = '', exclude = [], overflow = false, now = 0 } = {}) {
  const want = normModel(model);
  const rows = considerAccounts(accounts, { model: want, exclude, overflow, now });
  const usable = rows.filter((r) => r.ok);
  const pick = usable.find((r) => r.kind === 'subscription') || (overflow === true ? usable.find((r) => r.kind === 'api') : undefined);
  if (pick) return { to: pick.name, kind: pick.kind };

  const live = rows.filter((r) => r.skip !== 'disabled');
  const fresh = live.filter((r) => r.skip !== 'excluded');
  const withModel = fresh.filter((r) => r.skip !== 'no-model');
  // the first time an account with the model works again, under the overflow setting as it is now (the from-account
  // counts: it frees up at its own reset)
  const resets = live.filter((r) => r.until && (r.kind === 'subscription' || overflow === true)).map((r) => ms(r.until)).filter(Number.isFinite);
  const retryAt = resets.length ? new Date(Math.min(...resets)).toISOString() : '';
  const names = (skip) => withModel.filter((r) => r.skip === skip).map((r) => r.name);
  let reason; let detail;
  if (!want) { reason = 'model-unavailable'; detail = 'the job names no model'; }
  else if (!live.length) { reason = 'no-accounts'; detail = 'no account is switched on'; }
  else if (!fresh.length) { reason = 'all-tried'; detail = `every account was already tried (${live.map((r) => r.name).join(', ')})`; }
  else if (!withModel.length) { reason = 'model-unavailable'; detail = `no other account can run ${want} (${fresh.map((r) => r.name).join(', ')} cannot)`; }
  else if (names('api-overflow-off').length) { reason = 'api-only'; detail = `only API accounts have ${want} free (${names('api-overflow-off').join(', ')}) and API overflow is off`; }
  else { reason = 'all-limited'; detail = `every other account with ${want} is on its limit (${[...names('limited'), ...names('capped')].join(', ')})`; }
  return { wait: true, reason, retryAt, detail };
}

const slug = (s) => str(s, 200).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** `sw-<yyyymmddThhmmss>-<job slug>-<salt>`: the record's id and file name. `salt` = 4 hex characters from the host. */
export function switchId(at, job, salt = '') {
  const stamp = (iso(at) || '1970-01-01T00:00:00.000Z').replace(/[-:]/g, '').slice(0, 15);
  const tail = str(salt, 8).toLowerCase().replace(/[^a-z0-9]/g, '');
  return ['sw', stamp, slug(job) || 'job', tail].filter(Boolean).join('-');
}

/** The stored record: every field present, every word checked. Unknown extra fields are kept. */
export function normSwitchRecord(rec) {
  const r = rec && typeof rec === 'object' ? rec : {};
  const outcome = OUTCOMES.includes(r.outcome) ? r.outcome : acct(r.to) ? 'switched' : 'waiting';
  const waits = outcome !== 'switched';
  const to = outcome === 'switched' ? acct(r.to) : '';
  const at = iso(r.at);
  const job = str(r.job, 160).trim();
  return {
    ...r,
    $axf: SCHEMA,
    id: /^sw-[A-Za-z0-9][A-Za-z0-9._-]{0,115}$/.test(str(r.id, 120)) ? r.id : switchId(at, job || r.build),
    jobKind: word(r.jobKind, 'build-step'),
    job,
    build: str(r.build, 120).trim(),
    step: str(r.step, 80).trim(),
    from: acct(r.from),
    to,
    toKind: to ? (r.toKind === 'api' ? 'api' : 'subscription') : '',
    model: normModel(r.model),
    why: word(r.why, 'usage-limit'),
    detail: str(r.detail, 300).replace(/\s+/g, ' ').trim(),
    at,
    resetAt: iso(r.resetAt),
    outcome,
    waitReason: waits ? word(r.waitReason, outcome === 'waiting' ? 'all-limited' : '') : '',
    retryAt: waits ? iso(r.retryAt) : '',
    resumedAt: outcome === 'resumed' ? iso(r.resumedAt) : '',
    resumedOn: outcome === 'resumed' ? acct(r.resumedOn) : '',
    overflow: r.overflow === true,
    by: word(r.by, 'launcher'),
  };
}

const byAt = (a, b) => (ms(a.at) || 0) - (ms(b.at) || 0) || str(a.id).localeCompare(str(b.id));

/** The waiting list: every record whose outcome is `waiting`, oldest first. */
export function waitingOf(records) {
  return list(records).filter((r) => r && r.outcome === 'waiting').sort(byAt);
}

/** One row per model with waiting jobs: what the alert and the systems check say. */
export function waitingByModel(records) {
  const out = new Map();
  for (const r of waitingOf(records)) {
    const m = normModel(r.model) || 'unknown';
    const row = out.get(m) ?? { model: m, jobs: 0, since: r.at || '', retryAt: '', ids: [] };
    row.jobs += 1; row.ids.push(r.id);
    if (r.retryAt && (!row.retryAt || ms(r.retryAt) < ms(row.retryAt))) row.retryAt = r.retryAt;
    out.set(m, row);
  }
  return [...out.values()].sort((a, b) => a.model.localeCompare(b.model));
}

/** The read API's filters. `account` matches from, to or resumedOn; `since` is an ISO time or epoch ms. Newest first. */
export function filterSwitches(records, { build = '', account = '', since = '', outcome = '' } = {}) {
  const from = since === '' || since == null ? NaN : ms(/^\d+$/.test(String(since)) ? Number(since) : since);
  return list(records).filter((r) => r && typeof r === 'object'
    && (!build || r.build === build)
    && (!account || r.from === account || r.to === account || r.resumedOn === account)
    && (!outcome || r.outcome === outcome)
    && (!Number.isFinite(from) || (ms(r.at) || 0) >= from)).sort((a, b) => byAt(b, a));
}
