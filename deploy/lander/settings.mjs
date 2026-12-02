#!/usr/bin/env node
/**
 * settings.mjs — the lander's settings: read and change them, validated (lander-settings@1).
 *
 * One true source (settings-sources@1: `lander.*`, owner this module): the lander's own settings file on the VPS,
 *   <lander data dir>/config.json      (AXF_LANDER_DIR, default /opt/axf/.axf-console/lander)
 * on top of the defaults the repo ships (deploy/lander/config.json, then lander-core.mjs DEFAULTS). The lander reads
 * them on every tick (run.mjs readConfig), so a change is live within a minute. Every surface changes them through this
 * file: the console's REST routes (gate plugin: auto-lander/settings), the plugin commands behind MCP and voice,
 * `node deploy/lander/run.mjs set`, and a shell:
 *
 *   node deploy/lander/settings.mjs get [key] [--json]              the settings in force (with where each comes from)
 *   node deploy/lander/settings.mjs set key=value… [--by who] [--json]   change settings; every value is checked first
 *                                                                    and nothing is saved when one is refused
 *   node deploy/lander/settings.mjs reset key… [--by who]            back to the shipped default
 *   node deploy/lander/settings.mjs keys [--json]                    every setting: label, type, range, default
 *
 * Settings (SPEC below): sizeCapLines (the one-PR size cap), enabled, flakyReruns, maxAttempts, maxFixes, ciTimeoutMin,
 * fixTimeoutMin, backoffBaseMin / backoffFactor / backoffMaxMin, requiredChecks, and the rest of the lander's own
 * (ciNoneKickMin, notifyAfterAttempts, fixStartTries, cleanup, workflow, mergeMethod).
 * A value out of range is refused, never clamped: the caller hears why. requiredChecks takes a JSON array or a
 * `|`-separated line (check names hold commas).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from './lander-core.mjs';

export const SCHEMA = 'lander-settings@1';
export const STORE = 'deploy/lander/settings.mjs'; // the settings-sources owner of every lander.* key
const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);

/**
 * Every setting, in the order every surface lists them (the size cap first). type: bool | int | number | list | choice
 * | text; the ranges are the lander's own (lander-core.mjs RANGES).
 */
export const SPEC = Object.freeze([
  { key: 'sizeCapLines', label: 'Size cap (lines per PR)', type: 'int', help: 'Lines changed one PR may carry before a build\'s steps are split into 2, 3 or more PRs.' },
  { key: 'enabled', label: 'Lander on', type: 'bool', help: 'Off: the timer still ticks and every tick does nothing.' },
  { key: 'flakyReruns', label: 'Flaky reruns', type: 'int', help: 'Re-dispatches per head of a red CI that is an infra error with no test output (0 or 1). A real failure is never re-run.' },
  { key: 'maxAttempts', label: 'Max attempts', type: 'int', help: 'Failures one landing run may have before it stops and waits for Brett.' },
  { key: 'maxFixes', label: 'Max fixes', type: 'int', help: 'Fix sessions one PR may get on its own branch.' },
  { key: 'ciTimeoutMin', label: 'CI timeout (minutes)', type: 'int', help: 'CI still running after this long counts as a failure.' },
  { key: 'fixTimeoutMin', label: 'Fix timeout (minutes)', type: 'int', help: 'A fix session that pushed nothing within this long is a failed attempt.' },
  { key: 'backoffBaseMin', label: 'Backoff: first wait (minutes)', type: 'number', help: 'Minutes before the first retry.' },
  { key: 'backoffFactor', label: 'Backoff: factor', type: 'number', help: 'Each later wait is the one before times this.' },
  { key: 'backoffMaxMin', label: 'Backoff: longest wait (minutes)', type: 'number', help: 'No wait is longer than this.' },
  { key: 'requiredChecks', label: 'Required checks', type: 'list', help: 'Checks that must have reported on the head before CI counts as green.' },
  { key: 'ciNoneKickMin', label: 'Start CI after (minutes)', type: 'int', help: 'Minutes the lander waits on a head with no CI before it starts the run.' },
  { key: 'notifyAfterAttempts', label: 'Tell me from attempt', type: 'int', help: 'From this attempt on, every new attempt is posted.' },
  { key: 'fixStartTries', label: 'Fix start tries', type: 'int', help: 'Ticks in a row a fix session may fail to start before that counts as a failed attempt.' },
  { key: 'cleanup', label: 'Clean up after landing', type: 'bool', help: 'Remove a landed build\'s merged step branches and their worktrees.' },
  { key: 'workflow', label: 'CI workflow file', type: 'text', help: 'The workflow the lander starts and reads.' },
  { key: 'mergeMethod', label: 'Merge method', type: 'choice', options: ['merge', 'squash', 'rebase'], help: 'How a green PR is merged.' },
].map((s) => Object.freeze({ ...s, ...(L.RANGES[s.key] ? { min: L.RANGES[s.key][0], max: L.RANGES[s.key][1] } : {}), default: L.DEFAULTS[s.key] })));
export const KEYS = Object.freeze(SPEC.map((s) => s.key));
const specOf = (k) => SPEC.find((s) => s.key === k);

export class SettingError extends Error { constructor(m, key = '') { super(m); this.code = 'invalid'; this.key = key; } }

const boolOf = (v) => (typeof v === 'boolean' ? v : ['on', 'true', '1', 'yes'].includes(String(v).toLowerCase()) ? true : ['off', 'false', '0', 'no'].includes(String(v).toLowerCase()) ? false : null);
function listOf(v) {
  let list = v;
  if (typeof v === 'string') { const t = v.trim(); if (t.startsWith('[')) { try { list = JSON.parse(t); } catch { return null; } } else list = t ? t.split('|') : []; }
  return Array.isArray(list) ? list : null;
}

/** One value, checked → the stored value. Throws SettingError (code 'invalid') with a plain reason; never clamps. */
export function validate(key, value) {
  const sp = specOf(key);
  if (!sp) throw new SettingError(`unknown setting "${key}" (the lander's settings: ${KEYS.join(', ')})`, key);
  if (sp.type === 'bool') { const b = boolOf(value); if (b === null) throw new SettingError(`${key} is on or off`, key); return b; }
  if (sp.type === 'int' || sp.type === 'number') {
    const n = typeof value === 'number' ? value : (String(value ?? '').trim() === '' ? NaN : Number(value));
    if (!Number.isFinite(n) || (sp.type === 'int' && !Number.isInteger(n))) throw new SettingError(`${key} is a ${sp.type === 'int' ? 'whole number' : 'number'} from ${sp.min} to ${sp.max}`, key);
    if (n < sp.min || n > sp.max) throw new SettingError(`${key} is from ${sp.min} to ${sp.max} (got ${n})`, key);
    return n;
  }
  if (sp.type === 'list') {
    const list = listOf(value);
    if (!list) throw new SettingError(`${key} is a list of check names: a JSON array, or names separated by |`, key);
    const out = [...new Set(list.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))];
    if (list.some((x) => typeof x !== 'string')) throw new SettingError(`${key}: every check name is text`, key);
    if (out.length > 50) throw new SettingError(`${key} holds at most 50 names`, key);
    const long = out.find((x) => x.length > 200); if (long) throw new SettingError(`${key}: a check name is at most 200 characters ("${long.slice(0, 40)}…")`, key);
    return out;
  }
  if (sp.type === 'choice') { const c = String(value ?? '').trim(); if (!sp.options.includes(c)) throw new SettingError(`${key} is one of ${sp.options.join(', ')}`, key); return c; }
  const t = String(value ?? '').trim();
  if (key === 'workflow' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.ya?ml$/.test(t)) throw new SettingError('workflow is a workflow file name ending in .yml or .yaml', key);
  if (!t || t.length > 120) throw new SettingError(`${key} is 1 to 120 characters`, key);
  return t;
}

/** Cross-setting rules, checked on the whole result: a patch that is fine key by key can still make no sense. */
export function validateAll(settings) {
  if (settings.backoffMaxMin < settings.backoffBaseMin) throw new SettingError(`backoffMaxMin (${settings.backoffMaxMin}) is not below backoffBaseMin (${settings.backoffBaseMin}): the longest wait cannot be shorter than the first`, 'backoffMaxMin');
  return settings;
}

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
export const dataDir = (e = process.env) => resolve(e.AXF_LANDER_DIR || join(e.AXF_CONSOLE_ROOT || '/opt/axf', '.axf-console', 'lander'));
export const settingsFile = (e = process.env) => join(dataDir(e), 'config.json');
const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
// axf-data: not data (host-local settings of one host service, read by the lander on every tick)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); }

/** The settings in force and where each one comes from: the settings file (`saved`), the repo's config (`shipped`), else the default. */
export function load(e = process.env) {
  const shipped = readJson(join(HERE, 'config.json'), {}) || {};
  const saved = readJson(settingsFile(e), {}) || {};
  const settings = L.normConfig({ ...shipped, ...saved });
  const from = Object.fromEntries(KEYS.map((k) => [k, k in saved ? 'saved' : k in shipped ? 'shipped' : 'default']));
  return { settings: Object.fromEntries(KEYS.map((k) => [k, settings[k]])), from, file: settingsFile(e), updatedAt: String(saved.updatedAt || ''), updatedBy: String(saved.updatedBy || '') };
}

/** Change settings: every value validated, then the whole result; nothing is written when anything is refused. → { settings, changed } */
export function save(patch, { by = 'cli', e = process.env, at = new Date().toISOString() } = {}) {
  const cur = load(e); const next = { ...cur.settings }; const changed = [];
  for (const [k, v] of Object.entries(patch ?? {})) { const val = validate(k, v); if (JSON.stringify(val) !== JSON.stringify(cur.settings[k])) changed.push(k); next[k] = val; }
  validateAll(next);
  if (changed.length) {
    const saved = readJson(settingsFile(e), {}) || {};
    writeJson(settingsFile(e), { ...saved, ...Object.fromEntries(Object.keys(patch).map((k) => [k, next[k]])), updatedAt: at, updatedBy: String(by).slice(0, 80) });
  }
  return { settings: load(e).settings, changed };
}

/** Back to the shipped value: the key leaves the settings file. → { settings, changed } */
export function reset(keys, { by = 'cli', e = process.env, at = new Date().toISOString() } = {}) {
  for (const k of keys) if (!specOf(k)) throw new SettingError(`unknown setting "${k}" (the lander's settings: ${KEYS.join(', ')})`, k);
  const saved = readJson(settingsFile(e), {}) || {};
  const changed = keys.filter((k) => k in saved);
  if (changed.length) { for (const k of changed) delete saved[k]; writeJson(settingsFile(e), { ...saved, updatedAt: at, updatedBy: String(by).slice(0, 80) }); }
  return { settings: load(e).settings, changed };
}

/** `key=value` arguments (or the older `key value` pair) → a patch. */
export function parsePairs(args) {
  if (args.length === 2 && !args[0].includes('=') && specOf(args[0])) return { [args[0]]: args[1] };
  return Object.fromEntries(args.map((a) => { const i = a.indexOf('='); if (i < 1) throw new SettingError(`set takes key=value (got "${a}")`); return [a.slice(0, i), a.slice(i + 1)]; }));
}

const show = (v) => (v === true ? 'on' : v === false ? 'off' : Array.isArray(v) ? (v.length ? v.join(' | ') : '(none)') : String(v));

function main(argv) {
  const json = argv.includes('--json');
  const bi = argv.indexOf('--by'); const by = (bi >= 0 && argv[bi + 1]) || env('AXF_ACTOR', 'cli');
  const rest = argv.filter((a, i) => !a.startsWith('--') && !(bi >= 0 && i === bi + 1));
  const [cmd = 'get', ...args] = rest;
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  try {
    if (cmd === 'get') {
      const s = load();
      if (args[0]) { if (!specOf(args[0])) throw new SettingError(`unknown setting "${args[0]}" (${KEYS.join(', ')})`, args[0]); return print({ ok: true, key: args[0], value: s.settings[args[0]], from: s.from[args[0]] }, show(s.settings[args[0]])); }
      return print({ ok: true, ...s, owner: STORE }, KEYS.map((k) => `${k} = ${show(s.settings[k])}${s.from[k] === 'saved' ? '' : `   (${s.from[k]})`}`).join('\n'));
    }
    if (cmd === 'keys') return print({ ok: true, keys: SPEC, owner: STORE }, SPEC.map((s) => `${s.key.padEnd(20)} ${s.label}${s.min !== undefined ? ` (${s.min}-${s.max})` : s.options ? ` (${s.options.join(' | ')})` : ''}; default ${show(s.default)}`).join('\n'));
    if (cmd === 'set') {
      if (!args.length) throw new SettingError('set takes key=value…');
      const r = save(parsePairs(args), { by });
      return print({ ok: true, ...r }, r.changed.length ? `saved: ${r.changed.map((k) => `${k} = ${show(r.settings[k])}`).join(', ')} (the lander reads it on its next tick)` : 'nothing to change');
    }
    if (cmd === 'reset') {
      if (!args.length) throw new SettingError('reset takes one or more keys');
      const r = reset(args, { by });
      return print({ ok: true, ...r }, r.changed.length ? `back to the shipped value: ${r.changed.map((k) => `${k} = ${show(r.settings[k])}`).join(', ')}` : 'nothing to change');
    }
    process.exitCode = 2; return print({ ok: false, code: 'usage', error: `unknown command "${cmd}"` }, 'usage: settings.mjs get [key] | set key=value… | reset key… | keys   [--json] [--by who]');
  } catch (e) {
    process.exitCode = e.code === 'invalid' ? 2 : 1;
    if (json) console.log(JSON.stringify({ ok: false, code: e.code || 'error', error: e.message, key: e.key || '' })); else console.error(`refused: ${e.message}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main(process.argv.slice(2));
