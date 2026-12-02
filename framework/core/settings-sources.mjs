/**
 * settings-sources@1 resolver — who owns a setting key, and may this store write it? Pure, no IO.
 *
 * The registry (framework/schemas/settings-sources.json plus each plugin's settings-sources.json; loaded by
 * framework/cli/settings-audit.mjs loadSources) names one owner per setting: `sources[].store { file, key, module }`,
 * with the old keys as read `aliases[] { key, store, module }`. This module answers, for any writer:
 *
 *   ownerOf(reg, key)                → the source that owns `key` (as its stored key, a per-item key, or an alias), or null.
 *                                      A source with `store.scope` owns `<scope>.<key>`, never the bare key name
 *   checkWrite(reg, { key, store })  → { ok, code, why, owner }: a write is refused when `store` is not the key's owner
 *   guardWrite(reg, { key, store })  → the same, throwing SettingsSourceError on a refusal
 *   resolveKey(reg, key, { store })  → the one key to read and write instead: { key, module, file, alias }
 *
 * Scopes (`reg.scopes[] { scope, module, declaredIn?, decl?, label }`): a store whose settings are named with common
 * words (`enabled`, `intervalMin`, `on`) is a namespace. Outside its own file each of its keys is `<scope>.<key>`,
 * owned by `module`; the bare name stays every other store's to use for a setting of its own. `scopeOf(reg, file, decl)`
 * answers the scope a defaults table belongs to (the audit names its keys by it).
 *
 * `store` is the writer's module reference as the registry spells it (`framework/cli/build-limit.mjs`,
 * `plugin:build-orchestrator/pipeline.mjs`; a repo path under apps/console-web/plugins/ is the same thing).
 * Codes: '' (allowed), 'not_owner' (the key has an owner and it is another store), 'alias' (the key is a retired
 * read alias: nothing writes it again). A key no source names is not policed (`known: false`).
 *
 * Twin: apps/console-web/server/settings_sources.py. Both replay framework/spec/fixtures/settings-sources.json.
 * Kotlin: nothing to port (the stores are the Dev Console's and the VPS's; framework/spec/PORTING.md).
 */
export const SCHEMA = 'settings-sources@1';
const PLUGINS = 'apps/console-web/plugins/';
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** One spelling for a store reference: `plugin:<folder>/<file>` for anything under the plugins folder, else the path. */
export const storeRef = (ref) => { const s = str(ref).trim().replace(/\\/g, '/').replace(/^\.\//, ''); return s.startsWith(PLUGINS) ? `plugin:${s.slice(PLUGINS.length)}` : s; };
export const sameStore = (a, b) => !!storeRef(a) && storeRef(a) === storeRef(b);
/** Does a per-item pattern (`perAccount.<name>.building`) match the key? */
export function perItemMatch(pattern, key) {
  const p = str(pattern); if (!p) return false;
  const re = new RegExp(`^${p.split(/<[^>]+>/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^.]+')}$`);
  return re.test(str(key));
}
/**
 * The name a source's key goes by outside its own file. A store whose key names are common words (`enabled`,
 * `maxAttempts`) declares a `scope` (`lander`): everyone else, and every address, says `lander.enabled`, and the bare
 * name stays free for other stores' own settings.
 */
export const ownedKey = (s) => (s?.store?.scope ? `${s.store.scope}.${s.store.key}` : str(s?.store?.key));
const ownsKey = (s, key) => !!s?.store && (ownedKey(s) === key || (!s.store.scope && perItemMatch(s.store.perItem, key)));
/** An alias name that cannot be mistaken for another store's own key: dotted, or long (the CI check's rule). */
const distinctName = (key) => key.includes('.') || key.length >= 9;

export class SettingsSourceError extends Error { constructor(r) { super(r.why); this.code = r.code; this.owner = r.owner; this.key = r.key; this.store = r.store; } }

/** The source that owns `key`: by its stored key or per-item key first, else as an alias (of `store` when given). */
export function ownerOf(reg, key, { store = '' } = {}) {
  const k = str(key); const sources = Array.isArray(reg?.sources) ? reg.sources : [];
  const own = sources.find((s) => ownsKey(s, k));
  if (own) return { source: own, alias: null };
  for (const s of sources) {
    const al = (s.aliases ?? []).find((a) => a.key === k && (store ? sameStore(a.module, store) : distinctName(k)));
    if (al) return { source: s, alias: al };
  }
  if (store && distinctName(k)) for (const s of sources) { const al = (s.aliases ?? []).find((a) => a.key === k); if (al) return { source: s, alias: al }; }
  // a scoped store owns every `<scope>.<key>` no source names one by one
  const sc = scopesOf(reg).find((x) => k.startsWith(`${x.scope}.`) && k.length > x.scope.length + 1);
  if (sc) return { source: { id: `scope:${sc.scope}`, label: str(sc.label) || sc.scope, store: { file: str(sc.file), key: k.slice(sc.scope.length + 1), scope: sc.scope, module: sc.module } }, alias: null };
  return null;
}

/** The registry's scopes, the usable ones: each names its scope and the module that owns it. */
export const scopesOf = (reg) => (Array.isArray(reg?.scopes) ? reg.scopes : []).filter((x) => x && typeof x === 'object' && str(x.scope) && str(x.module));
/**
 * The scope a defaults table belongs to: `file` = the module that declares it (a repo path or a `plugin:` reference),
 * `decl` = the table's name. A scope with no `decl` covers every table of its file. '' = not a scoped store.
 */
export function scopeOf(reg, file, decl = '') {
  const f = storeRef(file);
  const hit = scopesOf(reg).find((x) => sameStore(x.declaredIn || x.module, f) && (!x.decl || x.decl === decl));
  return hit ? str(hit.scope) : '';
}

const ownerView = (s) => ({ id: str(s.id), label: str(s.label), key: ownedKey(s), module: storeRef(s.store?.module), file: str(s.store?.file) });

/** May `store` write `key`? → { ok, code, why, known, key, store, owner } */
export function checkWrite(reg, { key, store = '' } = {}) {
  const k = str(key); const st = storeRef(store);
  const hit = ownerOf(reg, k, { store: st });
  if (!hit) return { ok: true, code: '', why: '', known: false, key: k, store: st, owner: null };
  const owner = ownerView(hit.source);
  if (hit.alias) return { ok: false, code: 'alias', known: true, key: k, store: st, owner, why: `${k} is a retired read alias of "${owner.label}": its one true source is ${owner.key} in ${owner.module}; nothing stores ${k} again` };
  if (!sameStore(owner.module, st)) return { ok: false, code: 'not_owner', known: true, key: k, store: st, owner, why: `${k} ("${owner.label}") is owned by ${owner.module}: ${st || 'this store'} may read it, never write it` };
  return { ok: true, code: '', why: '', known: true, key: k, store: st, owner };
}

/** checkWrite, throwing on a refusal. */
export function guardWrite(reg, w) { const r = checkWrite(reg, w); if (!r.ok) throw new SettingsSourceError(r); return r; }

/** The one key to use instead of `key`: itself when it is the owner's key or unknown, the owner's key for an alias. */
export function resolveKey(reg, key, { store = '' } = {}) {
  const hit = ownerOf(reg, key, { store });
  if (!hit) return { key: str(key), module: storeRef(store), file: '', alias: false, known: false };
  return { key: hit.alias ? ownedKey(hit.source) : str(key), module: storeRef(hit.source.store.module), file: str(hit.source.store.file), alias: !!hit.alias, known: true };
}

/**
 * Duplicates for the ratchet (framework/spec/check-settings-sources.mjs): every key name the audit finds declared in
 * more than one store, explained or not. → { keys: { name: [stores] }, count }
 */
export function duplicatesOf(audit) {
  const keys = {};
  for (const x of Array.isArray(audit?.sameName) ? audit.sameName : []) keys[x.key] = [...new Set(x.stores)].sort();
  return { keys: Object.fromEntries(Object.keys(keys).sort().map((k) => [k, keys[k]])), count: Object.keys(keys).length };
}

/**
 * The ratchet: `now` (duplicatesOf) against the baseline. → { ok, findings: [{ rule, msg }], lowered }
 *  - a key name in two stores that the baseline does not list fails (`new-duplicate`);
 *  - a listed key that gained a store fails (`grew`);
 *  - the count may only go down (`count`); `lowered` = the baseline can be written lower (stale entries).
 */
export function ratchet(now, baseline) {
  const base = baseline?.keys && typeof baseline.keys === 'object' ? baseline.keys : {};
  const findings = [];
  for (const [k, stores] of Object.entries(now.keys)) {
    if (!base[k]) { findings.push({ rule: 'new-duplicate', msg: `${k} is defined in ${stores.length} stores (${stores.join(', ')}): one store owns a setting; register the owner in settings-sources and read it through the resolver` }); continue; }
    const extra = stores.filter((s) => !base[k].includes(s));
    if (extra.length) findings.push({ rule: 'grew', msg: `${k} is now also defined in ${extra.join(', ')}: the baseline lists ${base[k].join(', ')} only` });
  }
  const max = Number.isInteger(baseline?.count) ? baseline.count : Object.keys(base).length;
  if (now.count > max) findings.push({ rule: 'count', msg: `${now.count} setting keys are defined in two stores; the baseline allows ${max} (it only goes down)` });
  const stale = Object.keys(base).filter((k) => !now.keys[k]);
  return { ok: findings.length === 0, findings, lowered: stale.length > 0 || now.count < max, stale };
}
