/**
 * settings-store@1 — one store for every plugin setting and switch (spec: framework/spec/SETTINGS-STORE.md).
 *
 * Every plugin registers all its settings and switches in one place: `{ id, plugin, type, default, ownerOnly, rules }`,
 * where `rules` names the rule ids the setting tunes. The store lives on axHub (Postgres, behind axf-data) in the
 * data-store@1 namespace `settings-store`, and this module reads and writes it only through a data-store@1 client
 * (framework/core/data-store.mjs `createDataStore`): it never touches a disk or a network itself.
 *
 *   settings-store/registry/<plugin>        settings-registration@1   what the plugin registered
 *   settings-store/values/<plugin>/<id>     settings-value@1          one saved value, one record per key
 *   settings-store/migrations/<plugin>      settings-migration@1      what the move from the old per-plugin files kept
 *
 * One record per key, so two saves of different keys never meet, and two saves of the same key resolve as
 * **last save wins**: `set` re-reads and writes again on a data-store conflict, it never fails one. A key that has
 * no saved value reads as its registered default.
 *
 * Who may write (`actor = { kind, name, via }`, set by the transport, never by the caller):
 *   owner     Brett's own hand: `via` is one of OWNER_VIA and the transport did not mark the request non-human
 *   service   a console / axHub / orchestrator process (`svc:…`): registers, migrates and removes a plugin's settings
 *   session   everything else, and anything unreadable: a Claude session, a headless build, an agent
 * An **owner-only** key is refused from a session and from a service (`owner_only`); only the owner saves or resets
 * it. The registry is written by a service or the owner, never by a session (`not_service`), and a registration that
 * turns an owner-only setting into an open one is refused unless the owner makes it (`owner_only_lowered`).
 *
 * Pure parts (no IO): normDef, normRegistration, splitKey, checkValue, actorOf, isOwner, checkWrite, resolve,
 * planMigration. `createSettingsStore({ store })` is the only part that calls the data store.
 *
 * Fixture: framework/spec/fixtures/settings-store.json, replayed by framework/spec/check-settings-store.mjs.
 * Twins: none yet. Python (console server) and Kotlin are deferred gaps, listed in the spec.
 */
import { canonical } from './data-store.mjs';

export const SCHEMA = 'settings-store@1';
export const VERSION = 1;
export const FRAMES = ['settings-registration@1', 'settings-value@1', 'settings-migration@1', 'settings-view@1'];
/** The data-store@1 namespace, and the line its registry (data-store.mjs NAMESPACES, schemas/data-store.json) carries. */
export const NAMESPACE = 'settings-store';
export const NAMESPACE_ENTRY = Object.freeze({ label: 'Settings store: every plugin setting and switch', kinds: ['record'], today: '.axf-console/plugins/<folder>/settings.json' });
export const TYPES = ['switch', 'number', 'text', 'choice', 'list', 'json'];
export const ACTORS = ['owner', 'service', 'session'];
/** Ways an owner approval may arrive (the same list claude-settings@1 uses). */
export const OWNER_VIA = ['console', 'local'];
export const CODES = Object.freeze({
  invalid_key: 'the key is not <plugin>.<id>',
  unknown_key: 'no plugin registered this setting',
  invalid_value: 'the value does not fit the registered type',
  invalid_definition: 'a registered setting is malformed',
  wrong_plugin: 'a definition names another plugin',
  owner_only: 'the key is owner-only and the writer is not the owner',
  owner_only_lowered: 'a registration may not open an owner-only setting',
  not_service: 'only a service or the owner writes the registry',
});
export const LIMITS = Object.freeze({ settingsPerPlugin: 500, textChars: 4000, listItems: 500, jsonBytes: 65536, rulesPerSetting: 50, labelChars: 120, descriptionChars: 600 });
export const PATTERNS = Object.freeze({
  plugin: '^[a-z0-9][a-z0-9-]{0,79}$',
  id: '^[A-Za-z][A-Za-z0-9_-]*(\\.[A-Za-z0-9][A-Za-z0-9_-]*)*$',
  rule: '^[a-z0-9][a-z0-9-]*(\\.[a-z0-9][a-z0-9-]*)*$',
  service: '^svc:(console|orchestrator|axhub|cli|plugin:[a-z0-9][a-z0-9-]*)(/.+)?$',
});
const PLUGIN = new RegExp(PATTERNS.plugin);
const ID = new RegExp(PATTERNS.id);
const RULE = new RegExp(PATTERNS.rule);
const SERVICE = new RegExp(PATTERNS.service);
const ID_CHARS = 80;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const same = (a, b) => canonical(a) === canonical(b);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export class SettingsStoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message || CODES[code] || code);
    this.name = 'SettingsStoreError';
    this.code = CODES[code] ? code : 'invalid_definition';
    for (const k of ['key', 'plugin', 'id']) if (extra[k] !== undefined) this[k] = extra[k];
  }
}
const fail = (code, message, extra) => { throw new SettingsStoreError(code, message, extra); };

// ─── Keys ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `<plugin>.<id>`: a plugin folder never holds a dot, so the first dot splits it. */
export const keyOf = (plugin, id) => `${plugin}.${id}`;
/** `<plugin>.<id>` → { plugin, id, key }. Throws invalid_key. */
export function splitKey(key) {
  const s = str(key);
  const i = s.indexOf('.');
  const plugin = i < 0 ? '' : s.slice(0, i);
  const id = i < 0 ? '' : s.slice(i + 1);
  if (!PLUGIN.test(plugin) || !ID.test(id) || id.length > ID_CHARS) fail('invalid_key', `"${s}" is not <plugin>.<id>`, { key: s });
  return { plugin, id, key: s };
}
const plug = (plugin) => { const p = str(plugin); if (!PLUGIN.test(p)) fail('invalid_key', `"${plugin}" is not a plugin folder`, { plugin: p }); return p; };

// ─── Definitions ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Does `value` fit the definition? → { ok, value, why }. Nothing is coerced: a switch is true / false, a number is a
 * finite number inside min / max (an integer when the definition says so), a choice is one of its options, a list is
 * an array of strings (each one of `options` when the definition has them), json is a JSON object.
 */
export function checkValue(def, value) {
  const no = (why) => ({ ok: false, value: undefined, why });
  const yes = { ok: true, value, why: '' };
  switch (def?.type) {
    case 'switch': return typeof value === 'boolean' ? yes : no('a switch is true or false');
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return no('not a number');
      if (def.integer && !Number.isInteger(value)) return no('not a whole number');
      if (typeof def.min === 'number' && value < def.min) return no(`below the minimum ${def.min}`);
      if (typeof def.max === 'number' && value > def.max) return no(`above the maximum ${def.max}`);
      return yes;
    case 'text':
      if (typeof value !== 'string') return no('not text');
      return value.length <= (def.maxLength || LIMITS.textChars) ? yes : no(`longer than ${def.maxLength || LIMITS.textChars} characters`);
    case 'choice': return typeof value === 'string' && def.options.includes(value) ? yes : no(`not one of ${def.options.join(', ')}`);
    case 'list':
      if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return no('not a list of text items');
      if (value.length > LIMITS.listItems) return no(`more than ${LIMITS.listItems} items`);
      if (def.options && value.some((x) => !def.options.includes(x))) return no(`an item is not one of ${def.options.join(', ')}`);
      return yes;
    case 'json': {
      if (!isObj(value)) return no('not a JSON object');
      let text; try { text = canonical(JSON.parse(JSON.stringify(value))); } catch { return no('not JSON'); }
      return new TextEncoder().encode(text).length <= LIMITS.jsonBytes ? yes : no(`larger than ${LIMITS.jsonBytes} bytes`);
    }
    default: return no('unknown type');
  }
}

/**
 * One registered setting, normalised: { id, plugin, type, default, ownerOnly, rules, label, description?, min?, max?,
 * integer?, maxLength?, options?, legacy? }. `owner-only` is read as `ownerOnly`. Throws invalid_definition /
 * wrong_plugin.
 */
export function normDef(plugin, raw) {
  const p = plug(plugin);
  if (!isObj(raw)) fail('invalid_definition', `${p}: a setting is an object`, { plugin: p });
  const id = str(raw.id);
  const bad = (why) => fail('invalid_definition', `${p}.${id || '?'}: ${why}`, { plugin: p, id });
  if (!ID.test(id) || id.length > ID_CHARS) bad('id must match ' + PATTERNS.id);
  if (raw.plugin !== undefined && raw.plugin !== p) fail('wrong_plugin', `${p}.${id}: registered by ${p}, names plugin "${raw.plugin}"`, { plugin: p, id });
  if (!TYPES.includes(raw.type)) bad(`type must be one of ${TYPES.join(', ')}`);
  const owner = has(raw, 'ownerOnly') ? raw.ownerOnly : raw['owner-only'];
  if (typeof owner !== 'boolean') bad('ownerOnly must be true or false');
  if (!Array.isArray(raw.rules) || raw.rules.some((r) => !RULE.test(str(r))) || raw.rules.length > LIMITS.rulesPerSetting) bad('rules must be a list of rule ids (may be empty)');
  if (new Set(raw.rules).size !== raw.rules.length) bad('rules lists a rule twice');
  const def = { id, plugin: p, type: raw.type, default: undefined, ownerOnly: owner, rules: [...raw.rules].sort(), label: str(raw.label).trim().slice(0, LIMITS.labelChars) || id };
  if (str(raw.description).trim()) def.description = str(raw.description).trim().slice(0, LIMITS.descriptionChars);
  if (def.type === 'number') {
    for (const k of ['min', 'max']) if (raw[k] !== undefined) { if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) bad(`${k} must be a number`); def[k] = raw[k]; }
    if (def.min !== undefined && def.max !== undefined && def.min > def.max) bad('min is above max');
    if (raw.integer === true) def.integer = true;
  }
  if (def.type === 'text' && raw.maxLength !== undefined) {
    if (!Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > LIMITS.textChars) bad(`maxLength must be 1 to ${LIMITS.textChars}`);
    def.maxLength = raw.maxLength;
  }
  if (def.type === 'choice' || (def.type === 'list' && raw.options !== undefined)) {
    const o = raw.options;
    if (!Array.isArray(o) || !o.length || o.some((x) => typeof x !== 'string' || !x) || new Set(o).size !== o.length) bad('options must be a list of distinct text values');
    def.options = [...o];
  }
  if (raw.legacy !== undefined) {
    if (!Array.isArray(raw.legacy) || !raw.legacy.length || raw.legacy.some((l) => !isObj(l) || !str(l.file) || !str(l.key) || /(^|\/)\.\.(\/|$)|^\//.test(l.file))) bad('legacy must list { file, key } with file inside the plugin data folder');
    def.legacy = raw.legacy.map((l) => ({ file: l.file, key: l.key }));
  }
  if (!has(raw, 'default')) bad('default is required');
  const v = checkValue(def, raw.default);
  if (!v.ok) bad(`default: ${v.why}`);
  def.default = raw.default;
  return def;
}

/** A plugin's whole registration, normalised and sorted by id. Throws on a duplicate id or too many settings. */
export function normRegistration(plugin, defs) {
  const p = plug(plugin);
  if (!Array.isArray(defs)) fail('invalid_definition', `${p}: a registration is a list of settings`, { plugin: p });
  if (defs.length > LIMITS.settingsPerPlugin) fail('invalid_definition', `${p}: more than ${LIMITS.settingsPerPlugin} settings`, { plugin: p });
  const out = defs.map((d) => normDef(p, d));
  const seen = new Set();
  for (const d of out) { if (seen.has(d.id)) fail('invalid_definition', `${p}.${d.id}: registered twice`, { plugin: p, id: d.id }); seen.add(d.id); }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ─── Who is writing ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The actor as the store sees it. Fails closed: an owner needs `via` from OWNER_VIA and no `nonHuman` mark (the
 * transport sets it inside a Claude session, headless build or agent); a service needs a `svc:` name; everything else,
 * and anything unreadable, is a session.
 */
export function actorOf(raw) {
  const a = isObj(raw) ? raw : {};
  const name = str(a.name).slice(0, 80);
  const via = str(a.via).slice(0, 40);
  if (a.kind === 'owner' && OWNER_VIA.includes(via) && a.nonHuman !== true) return { kind: 'owner', name: name || 'owner', via };
  if (a.kind === 'service' && SERVICE.test(name) && a.nonHuman !== true) return { kind: 'service', name, via: via || 'service' };
  return { kind: 'session', name: name || 'unknown', via: a.kind === 'session' && via ? via : 'session' };
}
export const isOwner = (actor) => actorOf(actor).kind === 'owner';

/**
 * May `actor` save `value` under this definition? `current` is the value in force (saved, else default).
 * → { ok, code, why, unchanged }. An owner-only key is the owner's alone; a non-owner sending the value already in
 * force is answered ok with `unchanged: true` and nothing is written (a form that saves every field does not fail).
 */
export function checkWrite(def, actor, value, current) {
  const v = checkValue(def, value);
  const key = keyOf(def.plugin, def.id);
  if (!v.ok) return { ok: false, code: 'invalid_value', why: `${key}: ${v.why}`, unchanged: false };
  if (def.ownerOnly && !isOwner(actor)) {
    if (same(value, current)) return { ok: true, code: '', why: '', unchanged: true };
    return { ok: false, code: 'owner_only', why: `${key} is owner-only: only the owner changes it, by hand in the console`, unchanged: false };
  }
  return { ok: true, code: '', why: '', unchanged: false };
}

/** settings-view@1 for one key: the saved value when there is one and it still fits, else the default. */
export function resolve(def, record) {
  const out = { $axf: 'settings-view@1', key: keyOf(def.plugin, def.id), plugin: def.plugin, id: def.id, type: def.type, value: def.default, source: 'default', ownerOnly: def.ownerOnly, rules: def.rules, label: def.label };
  if (isObj(record) && has(record, 'value')) {
    if (checkValue(def, record.value).ok) Object.assign(out, { value: record.value, source: 'saved', at: str(record.at), by: str(record.by), via: str(record.via) });
    else out.stale = true; // a saved value the definition no longer accepts: the default is in force until the next save
  }
  return out;
}

// ─── Migration from the per-plugin files ─────────────────────────────────────────────────────────────────────────────

/**
 * Decide what the move from a plugin's old settings files keeps. Pure.
 *   defs    the plugin's registration; a setting with `legacy: [{ file, key }]` lists its old places, its own first
 *   found   what the caller read there: [{ file, key, value, savedAt }] (savedAt = the file's mtime, ISO)
 *   saved   ids that already have a value in the store
 * → { moves: [{ id, value, from, savedAt }], dropped: [{ id, from, value, why }], skipped: [{ id, why }] }
 *  - a key that already has a saved value is never overwritten (`already-saved`): the move is safe to run twice;
 *  - two copies that disagree: the one saved last is kept, the other is listed under `dropped`;
 *  - an owner-only key is taken from its own first-listed place only, never from another copy, so a move cannot
 *    change an owner-only value to something the owner did not save there (`owner-only-copy` / `owner-only-no-primary`);
 *  - a value the registered type refuses is not moved (`invalid-value`): the default is in force.
 */
export function planMigration(defs, found = [], saved = []) {
  const have = new Set(saved);
  const moves = [], dropped = [], skipped = [];
  for (const def of defs) {
    if (!def.legacy) continue;
    const cands = [];
    def.legacy.forEach((l, order) => { const f = found.find((x) => x && x.file === l.file && x.key === l.key && has(x, 'value')); if (f) cands.push({ from: { file: l.file, key: l.key }, value: f.value, savedAt: str(f.savedAt), order }); });
    if (!cands.length) continue;
    if (have.has(def.id)) { skipped.push({ id: def.id, why: 'already-saved' }); continue; }
    let pick;
    if (def.ownerOnly) {
      pick = cands.find((c) => c.order === 0);
      for (const c of cands) if (c !== pick) dropped.push({ id: def.id, from: c.from, value: c.value, why: 'owner-only-copy' });
      if (!pick) { skipped.push({ id: def.id, why: 'owner-only-no-primary' }); continue; }
    } else {
      pick = cands.reduce((best, c) => (c.savedAt > best.savedAt ? c : best), cands[0]);
      for (const c of cands) if (c !== pick && !same(c.value, pick.value)) dropped.push({ id: def.id, from: c.from, value: c.value, why: 'older-copy' });
    }
    if (!checkValue(def, pick.value).ok) { skipped.push({ id: def.id, why: 'invalid-value' }); dropped.push({ id: def.id, from: pick.from, value: pick.value, why: 'invalid-value' }); continue; }
    moves.push({ id: def.id, value: pick.value, from: pick.from, savedAt: pick.savedAt });
  }
  return { moves, dropped, skipped };
}

// ─── The store ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * createSettingsStore({ store, now?, root? }) — `store` is a data-store@1 client (get / put / update / delete / list).
 * `root` is where the store sits (default the `settings-store` namespace); only tests move it.
 *
 *   register(plugin, defs, { actor })   → { plugin, added, changed, removed, unchanged }   service / owner
 *   unregister(plugin, { actor })       → { plugin, removed }                               service / owner
 *   registry(plugin?)                   → [definition…]
 *   get(key)                            → settings-view@1 (throws unknown_key)
 *   all({ plugin?, rule? })             → [settings-view@1…] sorted by key
 *   set(key, value, { actor })          → settings-view@1 (+ unchanged); throws invalid_value / owner_only / unknown_key
 *   reset(key, { actor })               → settings-view@1 back on its default
 *   migrate(plugin, found, { actor })   → settings-migration@1                              service / owner
 */
export function createSettingsStore(o = {}) {
  const store = o.store;
  if (!store || typeof store.get !== 'function' || typeof store.update !== 'function') throw new SettingsStoreError('invalid_definition', 'createSettingsStore needs a data-store@1 client');
  const now = o.now || (() => new Date().toISOString());
  const root = str(o.root) || NAMESPACE;
  const cut = root.indexOf('/');
  const ns = cut < 0 ? root : root.slice(0, cut);
  const under = cut < 0 ? '' : `${root.slice(cut + 1)}/`;
  const regKey = (plugin) => `${root}/registry/${plugin}`;
  const valKey = (plugin, id) => `${root}/values/${plugin}/${id}`;
  const migKey = (plugin) => `${root}/migrations/${plugin}`;
  const listAll = async (prefix) => {
    const items = [];
    for (let after = ''; ;) {
      const page = await store.list(ns, { prefix: under + prefix, ...(after ? { after } : {}) });
      items.push(...page.items);
      if (!page.next) return items;
      after = page.next;
    }
  };
  const keyIn = (item) => `${ns}/${item.path}`;
  const defsOf = async (plugin) => { const r = await store.get(regKey(plugin)); return r && Array.isArray(r.data?.settings) ? r.data.settings : null; };
  const defOf = async (key) => {
    const k = splitKey(key);
    const def = ((await defsOf(k.plugin)) || []).find((d) => d.id === k.id);
    if (!def) fail('unknown_key', `no plugin registered ${k.key}`, k);
    return def;
  };
  const mayRegister = (actor, what) => { const a = actorOf(actor); if (a.kind === 'session') fail('not_service', `${what}: only a service or the owner writes the settings registry`); return a; };
  const remove = async (key) => { try { await store.delete(key, { force: true }); return true; } catch (e) { if (e?.code === 'not_found') return false; throw e; } };

  const api = {
    schema: SCHEMA,
    async register(plugin, defs, { actor } = {}) {
      const p = plug(plugin);
      const a = mayRegister(actor, p);
      const next = normRegistration(p, defs);
      let diff = null;
      await store.update(regKey(p), (cur) => {
        const before = cur && Array.isArray(cur.settings) ? cur.settings : [];
        const old = new Map(before.map((d) => [d.id, d]));
        for (const d of next) if (old.get(d.id)?.ownerOnly === true && !d.ownerOnly && a.kind !== 'owner') fail('owner_only_lowered', `${keyOf(p, d.id)} is owner-only: only the owner opens it`, { plugin: p, id: d.id });
        diff = {
          added: next.filter((d) => !old.has(d.id)).map((d) => d.id),
          changed: next.filter((d) => old.has(d.id) && !same(old.get(d.id), d)).map((d) => d.id),
          removed: before.filter((d) => !next.some((n) => n.id === d.id)).map((d) => d.id),
        };
        diff.unchanged = !!cur && !diff.added.length && !diff.changed.length && !diff.removed.length;
        return diff.unchanged ? undefined : { $axf: 'settings-registration@1', plugin: p, settings: next, at: now(), by: a.name, via: a.via };
      }, { create: true });
      return { plugin: p, ...diff };
    },
    async unregister(plugin, { actor } = {}) {
      const p = plug(plugin);
      mayRegister(actor, p);
      const values = await listAll(`values/${p}/`);
      for (const it of values) await remove(keyIn(it));
      await remove(migKey(p));
      const had = await remove(regKey(p));
      return { plugin: p, registered: had, removed: values.length };
    },
    async registry(plugin) {
      if (plugin !== undefined) return (await defsOf(plug(plugin))) || [];
      const out = [];
      for (const it of await listAll('registry/')) { const r = await store.get(keyIn(it)); if (r && Array.isArray(r.data?.settings)) out.push(...r.data.settings); }
      return out;
    },
    async get(key) {
      const def = await defOf(key);
      const r = await store.get(valKey(def.plugin, def.id));
      return resolve(def, r ? r.data : null);
    },
    async all({ plugin, rule } = {}) {
      const defs = (await api.registry(plugin)).filter((d) => !rule || d.rules.includes(rule));
      const out = [];
      for (const d of defs) { const r = await store.get(valKey(d.plugin, d.id)); out.push(resolve(d, r ? r.data : null)); }
      return out.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
    },
    async set(key, value, { actor } = {}) {
      const def = await defOf(key);
      const a = actorOf(actor);
      const vk = valKey(def.plugin, def.id);
      const cur = await store.get(vk);
      const verdict = checkWrite(def, a, value, resolve(def, cur ? cur.data : null).value);
      if (!verdict.ok) fail(verdict.code, verdict.why, { key: keyOf(def.plugin, def.id), plugin: def.plugin, id: def.id });
      if (verdict.unchanged) return { ...resolve(def, cur ? cur.data : null), unchanged: true };
      const record = { $axf: 'settings-value@1', key: keyOf(def.plugin, def.id), plugin: def.plugin, id: def.id, value, at: now(), by: a.name, via: a.via };
      // last save wins: update re-reads and writes again when another save got in between
      await store.update(vk, () => record, { create: true });
      return resolve(def, record);
    },
    async reset(key, { actor } = {}) {
      const def = await defOf(key);
      const vk = valKey(def.plugin, def.id);
      const cur = await store.get(vk);
      const verdict = checkWrite(def, actor, def.default, resolve(def, cur ? cur.data : null).value);
      if (!verdict.ok) fail(verdict.code, verdict.why, { key: keyOf(def.plugin, def.id), plugin: def.plugin, id: def.id });
      if (cur && !verdict.unchanged) await remove(vk);
      return resolve(def, null);
    },
    async migrate(plugin, found, { actor } = {}) {
      const p = plug(plugin);
      const a = mayRegister(actor, p);
      const defs = await defsOf(p);
      if (!defs) fail('unknown_key', `${p} has registered no settings`, { plugin: p });
      const saved = (await listAll(`values/${p}/`)).map((it) => it.path.slice(`${under}values/${p}/`.length));
      const plan = planMigration(defs, Array.isArray(found) ? found : [], saved);
      const at = now();
      const moved = [];
      for (const m of plan.moves) {
        const record = { $axf: 'settings-value@1', key: keyOf(p, m.id), plugin: p, id: m.id, value: m.value, at, by: a.name, via: 'migration', migratedFrom: m.from };
        // create only: a save that landed since the plan was made is newer than the old file and stays
        try { await store.put(valKey(p, m.id), record, { create: true }); moved.push(m); }
        catch (e) { if (e?.code !== 'exists') throw e; plan.skipped.push({ id: m.id, why: 'already-saved' }); }
      }
      const report = { $axf: 'settings-migration@1', plugin: p, at, by: a.name, moved, dropped: plan.dropped, skipped: plan.skipped };
      if (moved.length || plan.dropped.length) await store.update(migKey(p), (cur) => ({ ...report, runs: (cur?.runs || 0) + 1 }), { create: true });
      return report;
    },
  };
  return api;
}

/** The registry a schema file or a port mirrors. */
export function registry() {
  return { schema: SCHEMA, version: VERSION, frames: FRAMES, namespace: NAMESPACE, namespaceEntry: NAMESPACE_ENTRY, types: TYPES, actors: ACTORS, ownerVia: OWNER_VIA, codes: CODES, limits: LIMITS, patterns: PATTERNS };
}
