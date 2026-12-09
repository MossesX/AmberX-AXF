/**
 * pipeline-policy@1: the one retry setting and the one alert setting of the pipeline and every watchdog
 * (Tighten Up Watchdog review, rules 79, 83 and 84; Dec 7 2026).
 *
 *   pipeline.retries   how many times a step, session or build is retried before it stops and Brett is told.
 *                      One number for the dispatcher, the lander and every watchdog. A retry also needs an outside
 *                      cause and a logged reason (rule 5): `mayRetry()` answers both.
 *   pipeline.alerts    'batched' (FYIs held and sent as one push per pass) | 'each' (every FYI is its own push).
 *                      Anything that needs Brett goes at once in both modes. There is no 'off'.
 *
 * Both are defined once, in the Claude settings registry, and stored in the Claude settings document on the hub
 * (`/projects/_shared/_data/claude/settings.json`; AXF_CLAUDE_SETTINGS_FILE points elsewhere). This module is the
 * reader every doer uses instead of a setting of its own:
 *
 *   retries(opts)                  → integer 0-10 (3 when missing or not valid)
 *   alerts(opts)                   → 'batched' | 'each' ('batched' when missing or not valid)
 *   policy(opts)                   → { retries, alerts }
 *   mayRetry({ attempt, cause, reason }, opts) → { ok, why, left }
 *   alertRoute(kind, opts)         → 'now' | 'batch'
 *   migrate(values)                → { values, moved, dropped }: the old per-watcher keys folded into the two (pure)
 *
 * `opts`: { values } (settings already in hand: nothing is read), or { file } / { env } to say where the document is.
 * Reading never throws: a missing, unreadable or malformed document gives the defaults.
 *
 * Kotlin: nothing to port (the pipeline and its watchdogs run on the VPS only).
 */
import { join } from 'node:path';
import * as files from './data-files.mjs';

export const SCHEMA = 'pipeline-policy@1';
export const KEYS = Object.freeze({ retries: 'pipeline.retries', alerts: 'pipeline.alerts' });
export const DEFAULTS = Object.freeze({ retries: 3, alerts: 'batched' });
export const RETRIES_RANGE = Object.freeze([0, 10]);
export const ALERT_MODES = Object.freeze(['batched', 'each']);
/** Alert kinds that always go at once, whatever the mode. Every other kind is an FYI. */
export const URGENT_KINDS = Object.freeze(['needs-brett', 'blocked', 'failed', 'approval', 'stopped']);

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/* ------------------------------------------------------------------ values */

/** A whole number inside the range, or null when `v` is not one (a number, or a string of digits). */
function count(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= RETRIES_RANGE[0] && n <= RETRIES_RANGE[1] ? n : null;
}
/** The retry count in force for a stored value: the value when it is a whole number 0-10, else the default. */
export const normRetries = (v) => count(v) ?? DEFAULTS.retries;
/** The alert mode in force for a stored value. 'off', false and anything unknown are the default: alerts never go off. */
export const normAlerts = (v) => (ALERT_MODES.includes(v) ? v : DEFAULTS.alerts);
/** { retries, alerts } from a settings bag ({ 'pipeline.retries': 2, … }); missing keys = defaults. */
export function policyOf(values) {
  const v = isObj(values) ? values : {};
  return { retries: normRetries(v[KEYS.retries]), alerts: normAlerts(v[KEYS.alerts]) };
}

/* ------------------------------------------------------------------ the old keys */

/**
 * The keys the two settings replace, as their owners' scopes name them. `retries`: a number of retries, or a number of
 * attempts (`attempts: true`: one attempt is not a retry). `alerts`: the old value → the mode, where an old 'off'
 * (false) becomes batched because alerts no longer switch off. `removed`: gone with nothing in their place
 * (the dispatcher always fills free slots, up to the per-build cap).
 */
export const LEGACY = Object.freeze({
  retries: Object.freeze([
    { key: 'pipeline.maxRetries' }, { key: 'builds.maxRetries' }, { key: 'watchdog.maxRetries' }, { key: 'watchdog.retries' },
    { key: 'build-watchdog.maxRetries' }, { key: 'recovery-watchdog.maxRetries' }, { key: 'expected-state.maxRetries' },
    { key: 'watchdog-l2.maxAttempts', attempts: true }, { key: 'retry-ladder.maxAttempts', attempts: true }, { key: 'lander.maxAttempts', attempts: true },
  ]),
  alerts: Object.freeze([
    { key: 'recovery-watchdog.fyi' }, { key: 'watchdog.fyi' }, { key: 'watchdog.alerts' }, { key: 'builds.alerts' },
    { key: 'expected-state.notify' }, { key: 'watchdog-l2.notify' }, { key: 'reaper.notify' },
  ]),
  removed: Object.freeze(['builds.fillSlots', 'recovery-watchdog.fillSlots', 'watchdog.fillSlots']),
});
const OLD_ALERT = { batch: 'batched', batched: 'batched', each: 'each', every: 'each' };
/** Every old key, in one list. */
export const LEGACY_KEYS = Object.freeze([...LEGACY.retries.map((e) => e.key), ...LEGACY.alerts.map((e) => e.key), ...LEGACY.removed]);
export const isLegacyKey = (key) => LEGACY_KEYS.includes(key);
/** What replaced an old key: 'pipeline.retries' | 'pipeline.alerts' | '' (removed, nothing replaced it) | null (not an old key). */
export function replacedBy(key) {
  if (LEGACY.retries.some((e) => e.key === key)) return KEYS.retries;
  if (LEGACY.alerts.some((e) => e.key === key)) return KEYS.alerts;
  return LEGACY.removed.includes(key) ? '' : null;
}

/**
 * Fold the old keys of a settings bag into the two settings and drop them (pure; the bag is not changed).
 * A value already saved under the new key always wins. Several old retry keys: the lowest valid one is kept, so a
 * migration never raises what may be spent. Several old alert keys: 'each' wins only when none said batched.
 * → { values, moved: [{ from, to, value }], dropped: [key] }; `changed` is true when anything was moved or dropped.
 */
export function migrate(values) {
  const src = isObj(values) ? values : {};
  const out = { ...src };
  const moved = []; const dropped = [];
  const had = (k) => Object.hasOwn(src, k);

  const retryFrom = [];
  for (const e of LEGACY.retries) {
    if (!had(e.key)) continue;
    const n = count(typeof src[e.key] === 'number' && e.attempts ? Math.max(0, src[e.key] - 1) : src[e.key]);
    if (n !== null) retryFrom.push({ from: e.key, value: n });
    delete out[e.key]; dropped.push(e.key);
  }
  if (retryFrom.length && count(src[KEYS.retries]) === null) {
    const low = retryFrom.reduce((a, b) => (b.value < a.value ? b : a));
    out[KEYS.retries] = low.value; moved.push({ from: low.from, to: KEYS.retries, value: low.value });
  }

  const alertFrom = [];
  for (const e of LEGACY.alerts) {
    if (!had(e.key)) continue;
    const raw = src[e.key];
    const mode = typeof raw === 'boolean' ? DEFAULTS.alerts : OLD_ALERT[str(raw).toLowerCase()] ?? (str(raw).toLowerCase() === 'off' ? DEFAULTS.alerts : null);
    if (mode) alertFrom.push({ from: e.key, value: mode });
    delete out[e.key]; dropped.push(e.key);
  }
  if (alertFrom.length && !ALERT_MODES.includes(src[KEYS.alerts])) {
    const pick = alertFrom.find((a) => a.value === 'batched') ?? alertFrom[0];
    out[KEYS.alerts] = pick.value; moved.push({ from: pick.from, to: KEYS.alerts, value: pick.value });
  }

  for (const k of LEGACY.removed) if (had(k)) { delete out[k]; dropped.push(k); }
  return { values: out, moved, dropped, changed: dropped.length > 0 };
}

/* ------------------------------------------------------------------ reading */

/** The Claude settings document: AXF_CLAUDE_SETTINGS_FILE, else the hub's shared data folder. */
export function settingsFile(env = process.env) {
  if (env.AXF_CLAUDE_SETTINGS_FILE) return env.AXF_CLAUDE_SETTINGS_FILE;
  return join(env.AXHUB_PROJECTS_DIR || '/projects', '_shared', '_data', 'claude', 'settings.json');
}
/** The stored values (old keys folded in), or {} when there is no readable document. Never throws. */
export function readValues({ env = process.env, file = settingsFile(env) } = {}) {
  try {
    const d = files.readJsonSync(file, null);
    return isObj(d) && isObj(d.values) ? migrate(d.values).values : {};
  } catch { return {}; }
}
const valuesOf = (opts = {}) => (isObj(opts.values) ? migrate(opts.values).values : readValues(opts));

/** { retries, alerts } in force now. */
export const policy = (opts) => policyOf(valuesOf(opts));
/** How many retries a step, session or build gets (0-10; 3 when the setting is missing). */
export const retries = (opts) => policy(opts).retries;
/** The alert mode: 'batched' | 'each' ('batched' when the setting is missing). */
export const alerts = (opts) => policy(opts).alerts;

/* ------------------------------------------------------------------ what the two settings decide */

/**
 * May this failure be retried? `attempt` = retries already made (0 before the first retry). A retry needs an outside
 * cause (what broke that was not the work itself: a crash, a usage limit, a dead login, an outage) and a reason to
 * log, and has to be inside the setting. → { ok, why, left } where `left` is the retries left after this one.
 */
export function mayRetry({ attempt = 0, cause = '', reason = '' } = {}, opts) {
  const max = retries(opts);
  const made = Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
  if (!str(cause)) return { ok: false, why: 'no outside cause: a retry needs one', left: Math.max(0, max - made) };
  if (!str(reason)) return { ok: false, why: 'no reason to log: a retry needs one', left: Math.max(0, max - made) };
  if (made >= max) return { ok: false, why: max === 0 ? 'retries are off (pipeline.retries = 0)' : `out of retries (${made} of ${max} used)`, left: 0 };
  return { ok: true, why: '', left: max - made - 1 };
}

/** Where an alert goes: 'now' (its own push, at once) or 'batch' (held for the pass's one push). */
export function alertRoute(kind, opts) {
  if (URGENT_KINDS.includes(str(kind))) return 'now';
  return alerts(opts) === 'each' ? 'now' : 'batch';
}
