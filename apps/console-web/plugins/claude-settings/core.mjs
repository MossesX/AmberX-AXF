/**
 * Claude settings (claude-settings@1; build claude-settings, Brett, Nov 3 2026): settings for Claude itself that every
 * Claude session (voice, chat, Claude Code, headless agents) reads before acting.
 *
 * Registry: open, data only. registry.json here, plus registry.d/*.json next to it, plus the hub's
 * claude/registry.json; later entries with the same key replace earlier ones. No code change to add a setting.
 * Store: one document on axHub, `/projects/_shared/_data/claude/settings.json` (every project, every surface; claude.ai
 * reads it with axhub.memory_read project `shared`, area `data`, path `claude/settings.json`). AXF_CLAUDE_SETTINGS_FILE
 * points elsewhere (tests); without /projects it falls back to the plugin's data folder and says so (`live: false`).
 *
 * Who may change what: `owner: true` settings change only with an owner approval, which the transport derives from
 * Brett's signed-in console session (never from a request body, an MCP call, a CLI flag or the environment);
 * `owner: "raise"` numbers may be lowered by anyone and raised only by the owner (a toggle: anyone switches it off, only
 * the owner switches it on); `locked` settings change for nobody.
 * Retired keys (Dec 11 2026, the build pipeline was removed): every builds.*, pipeline.*, verification.* and headless.*
 * key, and notify.buildDone / notify.blocked, are no longer settings. A stored one is left out when the document is
 * read, and leaves the document on its next write or with `migrate`. A caller that still sets one is answered, not
 * failed: the key is listed under `ignored`.
 * The No wait switch itself does nothing here: the console server turns it into a standing all-scope veto pass
 * (control-pass@1, token-control) with the same owner approval, and revokes it when the switch goes off.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as files from '../../../../framework/core/data-files.mjs';
import { VIEW_FRAME, deviceOk, normView, viewProblem } from './web/view-core.mjs';

export const FRAME = 'claude-settings@1';

/** Keys that are no longer settings (the build pipeline was removed, Dec 11 2026). */
const RETIRED_PREFIX = /^(builds|pipeline|verification|headless|watchdog)\./;
const RETIRED_KEYS = new Set(['notify.buildDone', 'notify.blocked']);
const isLegacyKey = (key) => RETIRED_PREFIX.test(String(key)) || RETIRED_KEYS.has(String(key));
/** The stored values without retired keys. → { values, moved: [], dropped, changed } */
function migrate(values) {
  const out = { ...(values ?? {}) };
  const dropped = Object.keys(out).filter(isLegacyKey);
  for (const k of dropped) delete out[k];
  return { values: out, moved: [], dropped, changed: dropped.length > 0 };
}
const clip = (v, n) => String(v ?? '').slice(0, n);
/** Why an owner approval does not count here: this process runs inside a Claude session, headless run or agent ('' = it may). */
export function nonHumanSource(env = {}, headers = {}) {
  const e = env ?? {}; const h = {};
  for (const [k, v] of Object.entries(headers ?? {})) h[String(k).toLowerCase()] = String(v ?? '');
  if (e.CLAUDECODE) return 'a Claude Code session (CLAUDECODE)';
  if (e.CLAUDE_CODE_ENTRYPOINT) return `a Claude Code run (${clip(e.CLAUDE_CODE_ENTRYPOINT, 40)})`;
  if (e.AI_AGENT) return `an AI agent (${clip(e.AI_AGENT, 60)})`;
  if (['headless', 'agent'].includes(e.AXF_SURFACE)) return `a ${e.AXF_SURFACE} run (AXF_SURFACE)`;
  if (e.AXF_SESSION) return `session ${clip(e.AXF_SESSION, 60)} (AXF_SESSION)`;
  for (const k of ['x-axhub-session', 'x-axhub-source']) if (h[k] && h[k] !== 'console') return `${clip(h[k], 60)} (${k})`;
  return '';
}
export const FOLDER = 'claude-settings';
export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(process.env.AXF_ROOT || join(HERE, '../../../..'));
export const DATA_DIR = process.env.AXF_CLAUDE_SETTINGS_DATA || join(ROOT, '.axf-console', 'plugins', FOLDER);
export const KINDS = ['toggle', 'choice', 'number', 'text', 'time'];
export const LEVELS = ['simple', 'basic', 'developer', 'administrator'];
/** Ways an owner approval may arrive (set by the console server from the request, never by a caller). */
export const OWNER_VIA = ['console', 'local'];
/** Pass minutes per No wait duration ("until off" = the pass maximum, renewed before it ends). */
export const NO_WAIT_MINUTES = { '1h': 60, '4h': 240, untilOff: 240 };
/** "Until off" renews the pass when less than this is left. */
export const RENEW_BEFORE_MS = 30 * 60 * 1000;
/** Settings whose change while No wait is on means the pass has to be granted again. */
export const PASS_KEYS = ['noWait.enabled', 'noWait.includeIrreversible', 'noWait.duration'];

export class SettingsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
// data-store@1: the settings document and the audit log follow their namespaces onto axf-data (framework/core/data-files.mjs)
const readJson = (f) => files.readJsonSync(f, null);

/* ------------------------------------------------------------------ where things are */

/** The hub's shared data folder (/projects/_shared/_data), or null when the hub isn't mounted here. */
export function hubShared() {
  const projects = process.env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(projects) ? join(projects, '_shared', '_data') : null;
}
/** { file, live }: the settings document and whether it is the hub's copy. */
export function storeFile() {
  if (process.env.AXF_CLAUDE_SETTINGS_FILE) return { file: process.env.AXF_CLAUDE_SETTINGS_FILE, live: true };
  const hub = hubShared();
  return hub ? { file: join(hub, 'claude', 'settings.json'), live: true } : { file: join(DATA_DIR, 'settings.json'), live: false };
}

/* ------------------------------------------------------------------ registry */

function normEntry(e) {
  if (!isObj(e) || typeof e.key !== 'string' || !/^[A-Za-z][\w.-]{0,79}$/.test(e.key)) return null;
  if (!KINDS.includes(e.kind)) return null;
  const out = {
    key: e.key, group: typeof e.group === 'string' ? e.group : 'other', label: String(e.label || e.key).slice(0, 80), kind: e.kind,
    description: String(e.description || '').slice(0, 400), default: e.default, level: LEVELS.includes(e.level) ? e.level : 'basic',
    owner: e.owner === true ? true : e.owner === 'raise' ? 'raise' : false, locked: e.locked === true,
  };
  if (e.kind === 'choice') out.options = (Array.isArray(e.options) ? e.options : []).filter((o) => isObj(o) && typeof o.value === 'string').map((o) => ({ value: o.value, label: String(o.label || o.value) }));
  if (e.kind === 'number') for (const k of ['min', 'max', 'step']) if (typeof e[k] === 'number') out[k] = e[k];
  if (e.kind === 'number' && e.zeroIsNoCap === true) out.zeroIsNoCap = true; // a cap where 0 means none: 0 is the highest value, so only the owner sets it
  if (typeof e.shared === 'string') out.shared = e.shared;
  if (typeof e.effect === 'string') out.effect = e.effect;
  return valid(out, out.default) ? out : null;
}

/** Every group and setting: registry.json, registry.d/*.json, then the hub's claude/registry.json (same key = replaced). */
export function loadRegistry({ extra = [] } = {}) {
  const sources = [join(HERE, 'registry.json')];
  const dir = join(HERE, 'registry.d');
  if (existsSync(dir)) for (const f of readdirSync(dir).sort()) if (f.endsWith('.json')) sources.push(join(dir, f));
  const hub = hubShared();
  if (hub && !process.env.AXF_CLAUDE_SETTINGS_FILE) sources.push(join(hub, 'claude', 'registry.json'));
  const groups = new Map();
  const settings = new Map();
  const tabs = new Map();
  let policyDefaults = {};
  for (const doc of [...sources.map(readJson), ...extra]) {
    if (!isObj(doc)) continue;
    for (const g of Array.isArray(doc.groups) ? doc.groups : []) if (isObj(g) && typeof g.id === 'string') groups.set(g.id, { id: g.id, label: String(g.label || g.id), icon: g.icon || 'settings', order: Number(g.order) || 100, description: String(g.description || '') });
    for (const e of Array.isArray(doc.settings) ? doc.settings : []) { const n = normEntry(e); if (n) settings.set(n.key, n); }
    for (const t of Array.isArray(doc.tabs) ? doc.tabs : []) if (isObj(t) && typeof t.id === 'string') tabs.set(t.id, { id: t.id, label: String(t.label || t.id), icon: t.icon || 'settings', order: Number(t.order) || 100, description: String(t.description || ''), always: t.always === true, groups: Array.isArray(t.groups) ? t.groups.filter((g) => typeof g === 'string') : [] });
    if (isObj(doc.policyDefaults)) policyDefaults = doc.policyDefaults;
  }
  for (const s of settings.values()) if (!groups.has(s.group)) groups.set(s.group, { id: s.group, label: s.group, icon: 'settings', order: 900, description: '' });
  return { groups: [...groups.values()].sort((a, b) => a.order - b.order), settings: [...settings.values()], tabs: [...tabs.values()].sort((a, b) => a.order - b.order), policyDefaults };
}

/* ------------------------------------------------------------------ values */

/** Is `v` a value this setting can hold? */
export function valid(spec, v) {
  switch (spec.kind) {
    case 'toggle': return typeof v === 'boolean';
    case 'choice': return typeof v === 'string' && spec.options.some((o) => o.value === v);
    case 'number': return typeof v === 'number' && Number.isFinite(v) && (spec.min === undefined || v >= spec.min) && (spec.max === undefined || v <= spec.max);
    case 'text': return typeof v === 'string' && v.length <= 300;
    case 'time': return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    default: return false;
  }
}
/** A value as typed (CLI, MCP strings) → the setting's type, or undefined when it can't be. */
export function coerce(spec, v) {
  if (spec.kind === 'toggle' && typeof v === 'string') { const t = v.trim().toLowerCase(); return ['true', 'on', 'yes', '1'].includes(t) ? true : ['false', 'off', 'no', '0'].includes(t) ? false : undefined; }
  if (spec.kind === 'number' && typeof v === 'string' && v.trim() !== '') return Number(v);
  return v;
}

export function emptyDoc() { return { $axf: FRAME, updatedAt: '', values: {}, changed: {} }; }
/**
 * The settings document as it is in force: retired keys folded into the settings that replaced them. `retired` lists
 * what the stored copy still carries ({ moved, dropped }), or is absent when it carries none; it is never written.
 */
export function readDoc() {
  const { file } = storeFile();
  const d = readJson(file);
  if (!(isObj(d) && d.$axf === FRAME && isObj(d.values))) return emptyDoc();
  const m = migrate(d.values);
  const changed = Object.fromEntries(Object.entries(isObj(d.changed) ? d.changed : {}).filter(([k]) => !m.dropped.includes(k)));
  return { ...emptyDoc(), ...d, values: m.values, changed, ...(m.changed ? { retired: { moved: m.moved, dropped: m.dropped } } : {}) };
}
function writeDoc({ retired, ...d }) {
  const { file } = storeFile();
  files.writeJsonSync(file, d, 1);
}
/** What a retired key was replaced by, in plain words. */
export function retiredNote(key) {
  return `${key} was removed with the build pipeline: nothing replaced it`;
}
/**
 * Write the stored document without its retired keys. Nothing in force changes: the view reads the same before and
 * after. → { moved, dropped }
 */
export function migrateStore({ by = 'system', now = new Date() } = {}) {
  const doc = readDoc();
  if (!doc.retired) return { moved: [], dropped: [] };
  const at = now.toISOString();
  const changed = { ...doc.changed };
  for (const m of doc.retired.moved) changed[m.to] = { at, by: String(by).slice(0, 80), via: 'migration', why: `from ${m.from}` };
  writeDoc({ ...doc, updatedAt: at, changed });
  audit({ action: 'migrate', by, ...doc.retired });
  return doc.retired;
}
function audit(entry) {
  try { files.appendJsonlSync(join(DATA_DIR, 'audit.jsonl'), { at: new Date().toISOString(), ...entry }); } catch { /* audit is best effort */ }
}

/** The value in force: the stored one when it is still valid (and the setting isn't locked), else the default. */
export function valueOf(spec, doc) {
  if (spec.locked) return spec.default;
  const v = doc.values[spec.key];
  return v !== undefined && valid(spec, v) ? v : spec.default;
}

/** Who may change it, in plain words. */
export function whoSentence(spec) {
  if (spec.locked) return 'Locked: nobody changes it.';
  if (spec.owner === true) return "Owner-only: changes only with Brett's own click in the console.";
  if (spec.owner === 'raise') return spec.kind === 'toggle' ? 'Anyone may switch it off; only Brett switches it on.' : 'Anyone may lower it; only Brett raises it.';
  return 'Any Claude session may change it (axHub veto).';
}

/** Everything a Claude session needs: every setting with its value, default, who may change it and a plain description. */
export function view({ doc = readDoc(), registry = loadRegistry(), extras = {} } = {}) {
  const { live, file } = storeFile();
  const settings = registry.settings.map((s) => ({
    key: s.key, group: s.group, label: s.label, kind: s.kind, value: valueOf(s, doc), default: s.default, level: s.level,
    owner: s.owner, locked: s.locked, who: whoSentence(s), description: s.description,
    ...(s.options ? { options: s.options } : {}), ...(s.min !== undefined ? { min: s.min, max: s.max, step: s.step } : {}),
    ...(s.shared ? { shared: s.shared } : {}), ...(doc.changed[s.key] ? { changed: doc.changed[s.key] } : {}),
  }));
  const values = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  return {
    $axf: FRAME, live, store: live ? (process.env.AXF_CLAUDE_SETTINGS_FILE ? file : 'axHub /projects/_shared/_data/claude/settings.json') : file,
    updatedAt: doc.updatedAt || '', groups: registry.groups, tabs: registry.tabs, values, settings,
    howToUse: 'Read at session start and before acting; follow every value. Owner-only settings are changed only by Brett in the console.',
    ...extras,
  };
}

/**
 * Change settings. `patch` = { key: value }. `owner` = { via, name } from the transport (Brett's signed-in console
 * session) or null; ignored when this process runs inside a Claude session, headless build or agent. Refuses the whole patch on the first problem (nothing half-applied). Answers { changed, view }.
 */
export function setSettings(patch, { owner = null, by = 'unknown', registry = loadRegistry(), now = new Date(), env = process.env } = {}) {
  if (!isObj(patch) || !Object.keys(patch).length) throw new SettingsError('invalid', 'nothing to change: send { key: value, … }');
  // an owner approval never counts inside a Claude session, headless build or agent, whatever handed it over
  const isOwner = !!(owner && OWNER_VIA.includes(owner.via)) && !nonHumanSource(env);
  const doc = readDoc();
  const next = { ...doc.values };
  const changed = [];
  const ignored = [];
  for (const [key, raw] of Object.entries(patch)) {
    const spec = registry.settings.find((s) => s.key === key);
    if (!spec && isLegacyKey(key)) { ignored.push({ key, why: retiredNote(key) }); continue; }
    if (!spec) throw new SettingsError('not_found', `no Claude setting ${key}`);
    const v = coerce(spec, raw);
    if (!valid(spec, v)) throw new SettingsError('invalid', `${key}: ${JSON.stringify(raw)} is not a valid ${spec.kind}${spec.options ? ` (${spec.options.map((o) => o.value).join(', ')})` : ''}${spec.min !== undefined ? ` (${spec.min}-${spec.max})` : ''}`);
    const before = valueOf(spec, doc);
    if (spec.locked && v !== spec.default) throw new SettingsError('denied', `${key} is locked at ${JSON.stringify(spec.default)}`);
    if (spec.owner === true && !isOwner && v !== before) throw new SettingsError('denied', `${key} is owner-only: only Brett changes it, with his own click in the console (Settings → Plugins → Claude)`);
    const height = (n) => (spec.zeroIsNoCap && n === 0 ? Infinity : n);
    if (spec.owner === 'raise' && !isOwner && typeof before === 'number' && height(v) > height(before)) throw new SettingsError('denied', `${key} can only be raised${spec.zeroIsNoCap ? ' or removed (0 = no cap)' : ''} by Brett (console); lowering it is fine`);
    if (spec.owner === 'raise' && !isOwner && spec.kind === 'toggle' && v === true && before !== true) throw new SettingsError('denied', `${key} can only be switched on by Brett (console); switching it off is fine`);
    if (v !== before) { next[key] = v; changed.push({ key, from: before, to: v }); }
  }
  if (!changed.length) return { changed: [], ...(ignored.length ? { ignored } : {}), view: view({ doc, registry }) };
  const at = now.toISOString();
  const who = isOwner ? { by: owner.name || 'brett', via: owner.via } : { by: String(by || 'unknown').slice(0, 80), via: 'session' };
  const out = { ...doc, updatedAt: at, values: next, changed: { ...doc.changed } };
  for (const c of changed) out.changed[c.key] = { at, ...who };
  writeDoc(out);
  audit({ action: 'set', ...who, changed, ...(doc.retired ? { retired: doc.retired } : {}) });
  return { changed, ...(ignored.length ? { ignored } : {}), view: view({ doc: out, registry }) };
}

/**
 * Switch a setting back to its safe value without an owner (the server's own clock: No wait off at night or when
 * its pass ended). Only toggles going to false; never reachable from a request, an MCP call or the CLI.
 */
export function systemOff(key, why, { registry = loadRegistry(), now = new Date() } = {}) {
  const spec = registry.settings.find((s) => s.key === key);
  if (!spec || spec.kind !== 'toggle') throw new SettingsError('invalid', `${key} is not a toggle`);
  const doc = readDoc();
  if (valueOf(spec, doc) === false) return { changed: [] };
  const at = now.toISOString();
  const out = { ...doc, updatedAt: at, values: { ...doc.values, [key]: false }, changed: { ...doc.changed, [key]: { at, by: 'system', via: 'system', why: String(why).slice(0, 200) } } };
  writeDoc(out);
  audit({ action: 'system-off', key, why });
  return { changed: [{ key, from: true, to: false }] };
}

/* ------------------------------------------------------------------ views, per device */

/** claude-settings-view@1: next to the settings document, one entry per device. Not owner-only: it only changes a look. */
export const viewsFile = () => join(dirname(storeFile().file), 'views.json');
export function readViews() {
  const d = readJson(viewsFile());
  return isObj(d) && d.$axf === VIEW_FRAME && isObj(d.devices) ? d : { $axf: VIEW_FRAME, devices: {} };
}
const needDevice = (device) => { if (!deviceOk(device)) throw new SettingsError('invalid', 'name the device (--device <id>; the console shows it under View)'); };
export function getView(device) {
  needDevice(device);
  const all = readViews().devices;
  const e = Object.hasOwn(all, device) ? all[device] : null;
  return { device, saved: !!e, ...normView(e), ...(e?.name ? { name: e.name } : {}), ...(e?.updatedAt ? { updatedAt: e.updatedAt } : {}) };
}
export function setView(device, patch, { by = 'unknown', name, now = new Date() } = {}) {
  needDevice(device);
  if (!isObj(patch) || !Object.keys(patch).length) throw new SettingsError('invalid', 'nothing to change: send mode, position, labels or tab');
  const bad = viewProblem(patch);
  if (bad) throw new SettingsError('invalid', bad);
  const doc = readViews();
  const was = Object.hasOwn(doc.devices, device) ? doc.devices[device] : {};
  const next = { ...normView({ ...was, ...patch }), ...(name || was.name ? { name: String(name || was.name).slice(0, 60) } : {}), updatedAt: now.toISOString(), by: String(by).slice(0, 80) };
  // through data-files like the settings document (atomic locally; mirrored / served by axf-data per its mode)
  files.writeJsonSync(viewsFile(), { ...doc, devices: { ...doc.devices, [device]: next } }, 1);
  return getView(device);
}

/* ------------------------------------------------------------------ axHub's policy table (read only here) */

/** The hub's address from AXHUB_URL (which may name /mcp). */
export const hubBase = (env = process.env) => String(env.AXHUB_URL || 'https://axhub.amberxai.com').replace(/\/mcp\/?$/, '').replace(/\/+$/, '');
function hubToken(env) {
  if (env.AXHUB_TOKEN) return env.AXHUB_TOKEN.trim();
  try { return readFileSync(join(env.HOME || '', '.config', 'axhub', 'token'), 'utf8').trim(); } catch { return ''; }
}
/**
 * The live policy table (policy-table@1, framework/spec/AXHUB-POLICY-API.md). Read with the hub token: a bearer can
 * read, never write. → { hub, available: true, table } | { hub, available: false, message }, never a stale copy.
 */
export async function readPolicy({ env = process.env, fetch: f = globalThis.fetch } = {}) {
  const hub = hubBase(env);
  const token = hubToken(env);
  if (!token) return { hub, available: false, message: 'No axHub token here, so the table cannot be read.' };
  try {
    const r = await f(`${hub}/auth/api/policy`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (r.status === 404) return { hub, available: false, message: "axHub doesn't have the policy API yet: it needs axHub decision 119 (GET/PUT /auth/api/policy) deployed." };
    if (!r.ok) return { hub, available: false, message: `axHub answered ${r.status}.` };
    return { hub, available: true, table: await r.json() };
  } catch (e) { return { hub, available: false, message: `Can't reach axHub: ${String(e?.message ?? e).slice(0, 120)}` }; }
}

/* ------------------------------------------------------------------ No wait ↔ the veto pass */

const mins = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
/** Minutes past midnight in a time zone. */
export function clockMinutes(now, timeZone = 'America/New_York') {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}
/** Is `now` inside the window start → end (which may wrap past midnight)? */
export function inWindow(now, start, end, timeZone) {
  const t = clockMinutes(now, timeZone); const a = mins(start); const b = mins(end);
  return a === b ? false : a < b ? t >= a && t < b : t >= a || t < b;
}

/** The pass a No wait setting asks for: { minutes, include_irreversible }. */
export function passFor(values) {
  return { minutes: NO_WAIT_MINUTES[values['noWait.duration']] ?? 60, include_irreversible: values['noWait.includeIrreversible'] === true };
}

/**
 * What the server has to do now (pure). `pass` = the all-scope pass: { active, remainingMs, ended: 'expired'|'revoked'|null }.
 * → { action: 'none' } | { action: 'renew', minutes, include_irreversible } | { action: 'off', why, revoke }
 */
export function noWaitTick(values, pass, now = new Date(), timeZone = 'America/New_York') {
  if (values['noWait.enabled'] !== true) return { action: 'none' };
  if (values['noWait.autoOffAtNight'] === true && inWindow(now, values['noWait.nightStart'], values['noWait.nightEnd'], timeZone)) return { action: 'off', why: 'night: No wait turns off by itself at night', revoke: true };
  const untilOff = values['noWait.duration'] === 'untilOff';
  if (pass?.active) return untilOff && pass.remainingMs < RENEW_BEFORE_MS ? { action: 'renew', ...passFor(values) } : { action: 'none' };
  if (untilOff && pass?.ended === 'expired') return { action: 'renew', ...passFor(values) };
  return { action: 'off', why: pass?.ended === 'revoked' ? 'the No wait pass was revoked' : 'the No wait pass ended', revoke: false };
}

/** After an owner change: what to do with the pass. → 'grant' | 'revoke' | null */
export function passChange(changed, values) {
  const keys = new Set(changed.map((c) => c.key));
  if (keys.has('noWait.enabled')) return values['noWait.enabled'] ? 'grant' : 'revoke';
  return values['noWait.enabled'] && PASS_KEYS.some((k) => keys.has(k)) ? 'grant' : null;
}
