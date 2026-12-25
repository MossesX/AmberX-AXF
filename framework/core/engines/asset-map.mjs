/**
 * asset-map@1 (Build Studio rule "Every interface is an asset, in the skins' asset map", Dec 2026).
 *
 * The ONE engine every asset map goes through, so every map has the same shape and ids that never change. A build
 * registers an asset here ("here is a badge, its id, its parts") and never writes a map by hand; the engine checks the
 * shape, puts the asset in the map of its type and that map in the map of maps. A skin asks for a map the same way
 * every time (`maps.map('dialog')`, `maps.map('token')`) and reads what it can change from the map of maps
 * (`maps.mapOfMaps()`), with no code edits.
 *
 *   map type     one kind of asset: app, page, settings page, dialog, pop-up, menu, nav menu, toolbar, icon, logo,
 *                banner, badge, the token map, and any type added later (`defineMap`, or `adoptAssetTypes` for the
 *                asset@1 registry: every registered asset type gets a map, worked out from the registry, no list here)
 *   entry        one asset in a map: `{ id, map, label, owner, control, element, asset, in, parts, holds, was, meta }`
 *   part         a named piece inside an asset (a text field, a label, a row, a button, a section): not an asset of
 *                its own, but in the entry so a skin can restyle and rearrange it: `{ id, label, control, element,
 *                part, tokens, was }`
 *   holds        the assets an asset shows inside it. Logos, icons, banners and badges are always assets of their own
 *                (`standalone` maps), and so is every dialog and pop-up: they are held, never listed as a part
 *   ref          `<map>:<id>` names an asset, `<map>:<id>#<part>` a part of it. That is the address a skin uses.
 *
 * Ids never change. An id is given by the build, never made from a label, and is checked (lower-case words joined by
 * `.` or `-`; an app, plugin or library prefixes its own name, so two owners can never collide). Registering the same
 * id again by the same owner replaces the entry in place (hot reload); another owner is refused. A rename keeps the
 * old id working: the new entry lists it under `was`, the old ref resolves to the new entry and can never be given to
 * another asset. The same holds for parts. `assetMapDrift(before, after)` names every id a change dropped or moved,
 * which is what a check pins a shipped map with.
 *
 * What already existed is used, not copied: a part names its control by its control-registry@1 kind
 * (control-registry.mjs), the tokens that style an asset or a part come from token-map@1 (token-registry.mjs), and the
 * token map is itself one of the maps here (map `token`, generated from that table, read-only). skin-coverage.mjs
 * checks that every registered asset type has its map (`typesWithoutMap`).
 *
 * Pure: no IO, no DOM, nothing stored. `document()` gives the whole thing as plain data (asset-maps@1) and `load()`
 * takes it back, so where it is kept is the caller's business (axHub). Kotlin twin deferred (Android on hold,
 * spec/PORTING.md).
 */

import { CONTROL_OWN_ASSETS, controlAssetMap, controlElement } from './control-registry.mjs';
import { TOKEN_ID, TOKEN_MAP, mapElementOf, tokenMap } from './token-registry.mjs';

/** One map. */
export const ASSET_MAP_CONTRACT = 'asset-map@1';
/** The map of maps, and the whole set as one document. */
export const ASSET_MAPS_CONTRACT = 'asset-maps@1';

/** An asset id / a part id: lower-case words joined by `.` or `-`. Given by the build, never changed. */
export const ASSET_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const ASSET_ID_MAX = 120;
/** A map type id: lower-case kebab. */
export const MAP_TYPE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Who registered an asset: the framework, the shell, or one app, plugin or library. */
export const ASSET_OWNER = /^(?:framework|shell|(?:app|plugin|lib):[a-z0-9]+(?:-[a-z0-9]+)*)$/;
/** The id of the token map among the maps. */
export const TOKEN_MAP_TYPE = 'token';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);
const uniq = (a) => [...new Set(a)];
const freezeDeep = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freezeDeep(x); }
  return v;
};

/**
 * The map types every app starts with, in the order the map of maps lists them (append-only).
 *   standalone  always an asset of its own, even inside another asset: held, never a part
 *   control     the control-registry@1 kind that draws an asset of this map (null = none of its own)
 *   element     the token-map@1 element whose tokens style it (null = worked out from the control, or none)
 *   assetTypes  the asset@1 types whose assets land in this map
 *   source      `registered` = builds register into it; `generated` = made from another engine's table, read-only
 */
const t = (id, label, plural, o = {}) => Object.freeze({
  id, label, plural, standalone: o.standalone === true, control: o.control ?? null, element: o.element ?? null,
  assetTypes: Object.freeze(o.assetTypes ?? []), idPattern: 'asset', source: o.source ?? 'registered',
});
export const ASSET_MAP_TYPES = Object.freeze([
  t('app', 'App', 'Apps'),
  t('page', 'Page', 'Pages'),
  t('settings-page', 'Settings page', 'Settings pages', { element: 'settings', assetTypes: ['settings'] }),
  t('dialog', 'Dialog', 'Dialogs', { standalone: true, control: 'dialog', assetTypes: ['dialog'] }),
  t('popup', 'Pop-up', 'Pop-ups', { standalone: true, control: 'popup', assetTypes: ['popup'] }),
  t('menu', 'Menu', 'Menus', { control: 'menu', assetTypes: ['app-menu', 'context-menu'] }),
  t('nav-menu', 'Navigation menu', 'Navigation menus', { control: 'nav-menu', assetTypes: ['nav-menu'] }),
  t('toolbar', 'Toolbar', 'Toolbars', { control: 'toolbar', assetTypes: ['toolbar'] }),
  t('icon', 'Icon', 'Icons', { standalone: true, control: 'icon', assetTypes: ['icon-pack'] }),
  t('logo', 'Logo', 'Logos', { standalone: true, element: 'logo', assetTypes: ['logo', 'logo-mark', 'animated-logo'] }),
  t('banner', 'Banner', 'Banners', { standalone: true, control: 'banner', assetTypes: ['banner'] }),
  t('badge', 'Badge', 'Badges', { standalone: true, control: 'badge', assetTypes: ['badge'] }),
  Object.freeze({ ...t(TOKEN_MAP_TYPE, 'Token', 'Tokens', { source: 'generated' }), idPattern: 'token' }),
]);

const ID_PATTERNS = { asset: ASSET_ID, token: TOKEN_ID };

/* ================================================================== refs */

/** `<map>:<id>` or `<map>:<id>#<part>`. */
export const assetRef = (map, id, part = '') => `${map}:${id}${part ? `#${part}` : ''}`;

/** A ref back to `{ map, id, part }`, or null when it is not one. A token of the token map is named by its own id after `token:`. */
export function parseAssetRef(ref) {
  const m = /^([a-z][a-z0-9-]*):([^#\s]+)(?:#([a-z0-9.-]+))?$/.exec(str(ref, 400));
  if (!m) return null;
  const tokenId = m[1] === TOKEN_MAP_TYPE;
  if (!(tokenId ? TOKEN_ID : ASSET_ID).test(m[2]) || (m[3] && !ASSET_ID.test(m[3]))) return null;
  return { map: m[1], id: m[2], part: m[3] ?? '' };
}

/* ================================================================== shapes */

/** A map type as the engine keeps it; null when the id is not one. */
export function normalizeMapType(raw) {
  if (!isObj(raw) || !MAP_TYPE_ID.test(str(raw.id, 60))) return null;
  const id = str(raw.id, 60);
  const label = str(raw.label, 80) || id;
  return Object.freeze({
    id, label, plural: str(raw.plural, 80) || `${label}s`, standalone: raw.standalone === true,
    control: str(raw.control, 60) || null, element: str(raw.element, 60) || null,
    assetTypes: Object.freeze(uniq(list(raw.assetTypes).map((x) => str(x, 60)).filter(Boolean))),
    idPattern: raw.idPattern === 'token' ? 'token' : 'asset', source: raw.source === 'generated' ? 'generated' : 'registered',
  });
}

/** What is wrong with a map type (empty = sound). `known` = the types already defined, to catch two maps on one asset type. */
export function mapTypeErrors(raw, known = []) {
  if (!isObj(raw)) return ['a map type is an object: { id, label, … }'];
  const id = str(raw.id, 60);
  if (!MAP_TYPE_ID.test(id)) return [`map type "${id}": the id is lower-case kebab (dialog, nav-menu)`];
  const out = [];
  if (!str(raw.label, 80)) out.push(`map type ${id}: needs a plain label`);
  const control = str(raw.control, 60);
  if (control && !controlElement(control)) out.push(`map type ${id}: "${control}" is not a control kind (control-registry@1)`);
  const element = str(raw.element, 60);
  if (element && !TOKEN_MAP[element]) out.push(`map type ${id}: "${element}" is not an element of the token map (token-map@1)`);
  for (const at of list(raw.assetTypes)) {
    const other = known.find((k) => k.id !== id && k.assetTypes.includes(at));
    if (other) out.push(`map type ${id}: asset type "${at}" already lands in the ${other.id} map`);
  }
  return out;
}

const cleanIds = (v) => uniq(list(v).map((x) => str(x, ASSET_ID_MAX)).filter(Boolean));

/** A part as the engine keeps it (defaults filled in from the control). */
function normalizePart(raw) {
  const control = str(raw.control, 60) || null;
  const element = str(raw.element, 60) || (control ? mapElementOf(control) : null) || null;
  return {
    id: str(raw.id, ASSET_ID_MAX), label: str(raw.label, 120), control, element, part: str(raw.part, 60),
    tokens: uniq(list(raw.tokens).map((x) => str(x, 120)).filter(Boolean)), was: cleanIds(raw.was),
  };
}

/**
 * An entry as the engine keeps it: every field present, defaults filled in from the map type. `type` = the map type
 * it goes in. Shape only; `mapEntryErrors` says what is wrong with it.
 */
export function normalizeMapEntry(raw, type) {
  const o = isObj(raw) ? raw : {};
  const control = str(o.control, 60) || type?.control || null;
  const element = str(o.element, 60) || type?.element || (control ? mapElementOf(control) : null) || null;
  const asset = isObj(o.asset) && str(o.asset.type, 60) && str(o.asset.id, 120) ? { type: str(o.asset.type, 60), id: str(o.asset.id, 120) } : null;
  return {
    id: str(o.id, ASSET_ID_MAX), map: type?.id ?? str(o.map, 60), label: str(o.label, 120), owner: str(o.owner, 80),
    control, element, asset, in: str(o.in, 200),
    parts: list(o.parts).filter(isObj).map(normalizePart),
    holds: uniq(list(o.holds).map((x) => str(x, 200)).filter(Boolean)),
    was: cleanIds(o.was),
    meta: isObj(o.meta) ? { ...o.meta } : {},
  };
}

/** The word an owner's ids start with: `plugin:notes` → `notes`; the framework and the shell name their ids freely. */
export const ownerPrefix = (owner) => (/^(?:app|plugin|lib):/.test(owner) ? owner.slice(owner.indexOf(':') + 1) : '');

/**
 * What is wrong with one entry on its own (empty = sound): its id, label, owner, control, element, parts and the form
 * of its refs. `type` = its map type; `ctx.assetTypes` = the asset@1 type ids when the registry was adopted (the
 * entry's `asset.type` is then checked against the types that land in this map). Refs that point at nothing are found
 * by the engine, which knows the other maps.
 */
export function mapEntryErrors(raw, type, ctx = {}) {
  if (!isObj(raw)) return ['an asset is an object: { id, label, parts }'];
  if (!type) return [`"${str(raw.map, 60)}" is not a map: define it first (defineMap) or use one of the map of maps`];
  const e = normalizeMapEntry(raw, type);
  const at = `${type.id}:${e.id || '?'}`;
  const out = [];
  const pattern = ID_PATTERNS[type.idPattern] ?? ASSET_ID;
  if (!e.id) out.push(`${type.id}: an asset needs an id (it is given once and never changes)`);
  else if (!pattern.test(e.id) || String(raw.id).length > ASSET_ID_MAX) out.push(`${at}: the id is lower-case words joined by "." or "-", ${ASSET_ID_MAX} characters at most`);
  if (!e.label) out.push(`${at}: needs a plain label`);
  if (!ASSET_OWNER.test(e.owner)) out.push(`${at}: owner "${e.owner}" is not framework, shell, app:<id>, plugin:<id> or lib:<id>`);
  else {
    const prefix = ownerPrefix(e.owner);
    if (prefix && e.id && e.id !== prefix && !e.id.startsWith(`${prefix}.`)) out.push(`${at}: an id registered by ${e.owner} starts with "${prefix}."`);
  }
  if (e.control && !controlElement(e.control)) out.push(`${at}: "${e.control}" is not a control kind (control-registry@1)`);
  if (e.element && !TOKEN_MAP[e.element]) out.push(`${at}: "${e.element}" is not an element of the token map (token-map@1)`);
  if (raw.asset !== undefined && raw.asset !== null && !e.asset) out.push(`${at}: asset is { type, id } (the asset@1 file that carries it)`);
  if (e.asset && ctx.assetTypes) {
    if (!ctx.assetTypes.includes(e.asset.type)) out.push(`${at}: "${e.asset.type}" is not a registered asset type`);
    else if (!type.assetTypes.includes(e.asset.type)) out.push(`${at}: asset type "${e.asset.type}" does not land in the ${type.id} map`);
  }
  if (e.in && !parseAssetRef(e.in)) out.push(`${at}: in "${e.in}" is not a ref (<map>:<id>)`);
  if (e.in && e.in === assetRef(type.id, e.id)) out.push(`${at}: an asset is not inside itself`);
  for (const h of e.holds) if (!parseAssetRef(h) || parseAssetRef(h).part) out.push(`${at}: holds "${h}" is not a ref to an asset (<map>:<id>)`);
  for (const w of e.was) {
    if (!pattern.test(w)) out.push(`${at}: was "${w}" is not an id`);
    if (w === e.id) out.push(`${at}: was lists its own id`);
  }
  if (raw.parts !== undefined && !Array.isArray(raw.parts)) out.push(`${at}: parts is a list of { id, label, control }`);
  const seen = new Set();
  for (const p of e.parts) {
    const pat = `${at}#${p.id || '?'}`;
    if (!ASSET_ID.test(p.id)) out.push(`${pat}: a part needs an id (lower-case words joined by "." or "-")`);
    for (const name of [p.id, ...p.was]) {
      if (seen.has(name)) out.push(`${pat}: the part id "${name}" is used twice in this asset`);
      seen.add(name);
    }
    if (!p.label) out.push(`${pat}: needs a plain label`);
    if (!p.control && !p.element) out.push(`${pat}: needs the control that draws it (a control-registry@1 kind) or the token-map element that styles it`);
    if (p.control && !controlElement(p.control)) out.push(`${pat}: "${p.control}" is not a control kind (control-registry@1)`);
    else if (p.control && CONTROL_OWN_ASSETS.includes(p.control)) {
      out.push(`${pat}: a ${controlElement(p.control).label.toLowerCase()} is always an asset of its own: register it in the ${controlAssetMap(p.control)} map and list it under holds`);
    }
    if (p.element && !TOKEN_MAP[p.element]) out.push(`${pat}: "${p.element}" is not an element of the token map (token-map@1)`);
    else if (p.part && p.element && !(p.part in TOKEN_MAP[p.element].parts)) out.push(`${pat}: the ${p.element} element has no "${p.part}" part in the token map`);
    if (p.part && !p.element) out.push(`${pat}: part "${p.part}" needs the element it is a part of`);
    for (const tok of p.tokens) if (!TOKEN_ID.test(tok)) out.push(`${pat}: "${tok}" is not a --fx-* token`);
    for (const w of p.was) if (!ASSET_ID.test(w)) out.push(`${pat}: was "${w}" is not an id`);
  }
  return out;
}

/* ================================================================== the token map as a map */

/** One token of token-map@1 in the entry shape every map has. */
const tokenEntry = (tk) => ({
  id: tk.id, map: TOKEN_MAP_TYPE, label: tk.description || tk.id, owner: 'framework', control: null, element: TOKEN_MAP[tk.element] ? tk.element : null,
  asset: null, in: '', parts: [], holds: [], was: [],
  meta: { element: tk.element, part: tk.part ?? '', prop: tk.prop ?? '', state: tk.state, area: tk.area, kind: tk.kind, fills: tk.fills, level: tk.level, scheme: tk.scheme },
});

/** The tokens of one element's part, every state (`part` omitted = the whole element), sorted. */
function elementTokens(entries, element, part) {
  return entries.filter((e) => e.meta.element === element && (part === undefined || e.meta.part === part)).map((e) => e.id);
}

/* ================================================================== the engine */

/**
 * A set of maps. `tokens` = the registry document's tokens (framework/schemas/token-registry.json → `tokens`), so
 * the token map is the complete one; without it the map is the generated cases. `from` = a document() to start from.
 *
 * Every call that changes something answers `{ ok, problems }` and changes nothing when it is not ok.
 */
export function createAssetMaps({ tokens = [], from } = {}) {
  /** map type id → type, in definition order */
  const types = new Map(ASSET_MAP_TYPES.map((x) => [x.id, x]));
  /** map type id → (id → entry) */
  const entries = new Map();
  /** map type id → (old id → current id) */
  const aliases = new Map();
  let assetTypes = null;
  let version = 0;
  let tokenCache = null;

  const tokenEntries = () => (tokenCache ??= freezeDeep(tokenMap({ registered: tokens }).map(tokenEntry)));
  let tokenIndex = null;
  const tokenGet = (id) => (tokenIndex ??= new Map(tokenEntries().map((e) => [e.id, e]))).get(id) ?? null;

  const bucket = (m, id) => { if (!m.has(id)) m.set(id, new Map()); return m.get(id); };
  const generated = (type) => type.source === 'generated';
  const rows = (type) => (generated(type) ? tokenEntries() : [...bucket(entries, type.id).values()]);

  /** The entry a ref names, following a rename; null when there is none. */
  const find = (map, id) => {
    const type = types.get(map);
    if (!type) return null;
    if (generated(type)) return tokenGet(id);
    const own = bucket(entries, map);
    return own.get(id) ?? own.get(bucket(aliases, map).get(id)) ?? null;
  };
  const resolve = (ref) => {
    const r = typeof ref === 'string' ? parseAssetRef(ref) : isObj(ref) ? { map: str(ref.map, 60), id: str(ref.id, ASSET_ID_MAX), part: str(ref.part, ASSET_ID_MAX) } : null;
    if (!r) return null;
    const entry = find(r.map, r.id);
    if (!entry) return null;
    if (!r.part) return { ref: assetRef(entry.map, entry.id), entry, part: null };
    const part = entry.parts.find((p) => p.id === r.part || p.was.includes(r.part));
    return part ? { ref: assetRef(entry.map, entry.id, part.id), entry, part } : null;
  };

  function defineMap(raw) {
    const problems = mapTypeErrors(raw, [...types.values()]);
    const type = problems.length ? null : normalizeMapType(raw);
    if (!type) return { ok: false, problems };
    const had = types.get(type.id);
    if (had && (ASSET_MAP_TYPES.includes(had) || generated(had))) {
      // a starting map is what it is; defining it again the same way is fine, another way is refused
      const same = JSON.stringify(had) === JSON.stringify(type);
      return same ? { ok: true, problems: [], type: had } : { ok: false, problems: [`map type ${type.id} is one of the framework's own and cannot be redefined`] };
    }
    if (had && had.idPattern !== type.idPattern) return { ok: false, problems: [`map type ${type.id}: the ids of a map never change form`] };
    types.set(type.id, type);
    version++;
    return { ok: true, problems: [], type };
  }

  /**
   * Give every registered asset type its map (`spec` = framework/schemas/asset-types.json → `types`): a type one of
   * the maps already takes lands there; every other type gets a map of its own, named after it. Nothing is listed
   * here, so a type added to the registry later has its map the next time this runs.
   */
  function adoptAssetTypes(spec) {
    if (!isObj(spec)) return { ok: false, problems: ['adoptAssetTypes takes asset-types.json → types'], added: [] };
    const added = []; const problems = [];
    for (const [type, def] of Object.entries(spec)) {
      if ([...types.values()].some((x) => x.assetTypes.includes(type))) continue;
      if (types.has(type)) { problems.push(`asset type "${type}": a map called ${type} exists but does not take the type`); continue; }
      const label = str(def?.label, 80) || type;
      const r = defineMap({ id: type, label, plural: `${label} assets`, assetTypes: [type], control: controlElement(type) ? type : null, element: TOKEN_MAP[type] ? type : null });
      if (r.ok) added.push(type); else problems.push(...r.problems);
    }
    assetTypes = Object.keys(spec);
    return { ok: !problems.length, problems, added };
  }

  /** The problems of one entry against what is already here: another owner's id, an id that was renamed away, a taken old id. */
  function clashErrors(e) {
    const out = [];
    const at = assetRef(e.map, e.id);
    const own = bucket(entries, e.map); const old = bucket(aliases, e.map);
    const had = own.get(e.id);
    if (had && had.owner !== e.owner) out.push(`${at}: this id is ${had.owner}'s; an id is never given to another asset`);
    if (!had && old.has(e.id)) out.push(`${at}: this id was renamed to ${old.get(e.id)} and can never be used again`);
    for (const w of e.was) {
      const holder = own.get(w);
      if (holder && holder.owner !== e.owner) out.push(`${at}: was "${w}" is ${holder.owner}'s asset`);
      if (old.has(w) && old.get(w) !== e.id) out.push(`${at}: the old id "${w}" already belongs to ${old.get(w)}`);
    }
    // the entry this one replaces: the same id, or the one it is renamed from
    const prev = had ?? e.was.map((w) => own.get(w)).find((x) => x && x.owner === e.owner);
    if (prev) {
      // an asset's old ids and its parts' ids stay: dropping one would break a skin that names it
      for (const w of prev.was) if (w !== e.id && !e.was.includes(w)) e.was.push(w);
      for (const hp of prev.parts) {
        const names = [hp.id, ...hp.was];
        const np = e.parts.find((p) => names.includes(p.id) || p.was.some((w) => names.includes(w)));
        if (!np) out.push(`${at}#${hp.id}: a part's id never goes away; keep the part, or rename it and list "${hp.id}" under its was`);
        else for (const n of names) if (n !== np.id && !np.was.includes(n)) np.was.push(n);
      }
    }
    return out;
  }

  /**
   * Register one asset, or a list of them (all or nothing). `raw.map` says which map; `opts.owner` is who registers
   * (an entry may carry its own). Registering an id again by the same owner replaces it in place.
   * Answers `{ ok, problems, refs }`.
   */
  function register(raw, opts = {}) {
    const batch = list(raw);
    if (!batch.length) return { ok: false, problems: ['nothing to register'], refs: [] };
    const problems = []; const ready = [];
    for (const item of batch) {
      const type = isObj(item) ? types.get(str(item.map, 60)) : null;
      const withOwner = isObj(item) ? { ...item, owner: str(item.owner, 80) || str(opts.owner, 80) } : item;
      if (type && generated(type)) { problems.push(`${type.id}: this map is generated (token-map@1, framework/core/engines/token-registry.mjs → TOKEN_MAP); add the token there`); continue; }
      const errs = mapEntryErrors(withOwner, type, { assetTypes });
      if (errs.length) { problems.push(...errs); continue; }
      const e = normalizeMapEntry(withOwner, type);
      if (ready.some((x) => x.map === e.map && (x.id === e.id || x.was.includes(e.id) || e.was.includes(x.id)))) problems.push(`${assetRef(e.map, e.id)}: registered twice in one call`);
      problems.push(...clashErrors(e));
      ready.push(e);
    }
    if (problems.length) return { ok: false, problems, refs: [] };
    for (const e of ready) {
      const own = bucket(entries, e.map); const old = bucket(aliases, e.map);
      for (const w of e.was) { own.delete(w); old.set(w, e.id); }
      own.set(e.id, freezeDeep(e));
    }
    version++;
    return { ok: true, problems: [], refs: ready.map((e) => assetRef(e.map, e.id)) };
  }

  /** Take out everything one owner registered (a plugin being uninstalled leaves nothing behind). Answers what went. */
  function removeOwner(owner) {
    const removed = [];
    for (const [map, own] of entries) {
      for (const [id, e] of [...own]) {
        if (e.owner !== owner) continue;
        own.delete(id);
        for (const [w, to] of [...bucket(aliases, map)]) if (to === id) bucket(aliases, map).delete(w);
        removed.push(assetRef(map, id));
      }
    }
    if (removed.length) version++;
    return { ok: true, problems: [], removed };
  }

  const typeRow = (type) => ({
    id: type.id, label: type.label, plural: type.plural, standalone: type.standalone, control: type.control, element: type.element,
    assetTypes: [...type.assetTypes], source: type.source, count: rows(type).length,
  });

  /**
   * One map, the same shape whichever it is: `{ $axf, map, label, plural, standalone, source, count, entries }`.
   * `filter` narrows it: `owner`, `in` (a ref: the assets inside that one), `element`, `q` (words in the id or label).
   * Null when there is no such map.
   */
  function map(id, filter = {}) {
    const type = types.get(id);
    if (!type) return null;
    const q = str(filter.q, 120).toLowerCase();
    const inside = filter.in ? resolve(filter.in)?.ref ?? str(filter.in, 200) : '';
    const hit = rows(type).filter((e) => (!filter.owner || e.owner === filter.owner) && (!inside || resolve(e.in)?.ref === inside || e.in === inside)
      && (!filter.element || (e.meta.element ?? e.element) === filter.element) && (!q || e.id.includes(q) || e.label.toLowerCase().includes(q)));
    const sorted = generated(type) ? hit : [...hit].sort((a, b) => a.id.localeCompare(b.id));
    const { id: _id, count: _count, ...head } = typeRow(type);
    return { $axf: ASSET_MAP_CONTRACT, map: type.id, ...head, count: sorted.length, entries: sorted };
  }

  /** The map of maps: every map there is, in definition order, with how many assets each holds. What a skin reads first. */
  const mapOfMaps = () => ({ $axf: ASSET_MAPS_CONTRACT, maps: [...types.values()].map(typeRow) });

  /**
   * The tokens that style an asset (`<map>:<id>`) or one part of it (`<map>:<id>#<part>`): the token-map cases of its
   * element (and part), plus the tokens the part lists itself. What a skin sets to restyle it. [] when there is none.
   */
  function tokensOf(ref) {
    const r = resolve(ref);
    if (!r) return [];
    if (r.entry.map === TOKEN_MAP_TYPE) return [r.entry.id];
    const all = tokenEntries();
    if (r.part) return uniq([...(r.part.element ? elementTokens(all, r.part.element, r.part.part || undefined) : []), ...r.part.tokens]);
    return r.entry.element ? elementTokens(all, r.entry.element) : [];
  }

  /** The assets inside one (`in` points at it), any map, sorted by ref. */
  function within(ref) {
    const r = resolve(ref);
    if (!r) return [];
    const out = [];
    for (const [, own] of entries) for (const e of own.values()) if (e.in && resolve(e.in)?.ref === r.ref) out.push(e);
    return out.sort((a, b) => assetRef(a.map, a.id).localeCompare(assetRef(b.map, b.id)));
  }

  /**
   * What is wrong across the maps (empty = sound): an `in` or `holds` that points at nothing, an asset held that is
   * not in a map, an asset inside one of its own children, and, once the asset registry was adopted, a registered
   * asset type with no map.
   */
  function check() {
    const problems = [];
    for (const [mapId, own] of entries) {
      for (const e of own.values()) {
        const at = assetRef(mapId, e.id);
        if (e.in) {
          if (!resolve(e.in)) problems.push(`${at}: in "${e.in}" is not in any map`);
          else {
            const seen = new Set([at]);
            for (let up = resolve(e.in); up; up = up.entry.in ? resolve(up.entry.in) : null) {
              if (seen.has(up.ref)) { problems.push(`${at}: is inside itself through ${up.ref}`); break; }
              seen.add(up.ref);
            }
          }
        }
        for (const h of e.holds) if (!resolve(h)) problems.push(`${at}: holds "${h}", which is not in any map`);
      }
    }
    if (assetTypes) for (const type of assetTypes) if (![...types.values()].some((x) => x.assetTypes.includes(type))) problems.push(`asset type "${type}" has no map in the map of maps`);
    return problems;
  }

  /** Everything as plain data (asset-maps@1): the map types, every registered entry, every renamed id. Generated maps are not copied. */
  function document() {
    const out = { $axf: ASSET_MAPS_CONTRACT, types: [...types.values()].map((x) => ({ ...x, assetTypes: [...x.assetTypes] })), maps: {}, renamed: {} };
    for (const type of types.values()) {
      if (generated(type)) continue;
      const own = [...bucket(entries, type.id).values()].sort((a, b) => a.id.localeCompare(b.id));
      if (own.length) out.maps[type.id] = JSON.parse(JSON.stringify(own));
      const old = Object.fromEntries([...bucket(aliases, type.id)].sort(([a], [b]) => a.localeCompare(b)));
      if (Object.keys(old).length) out.renamed[type.id] = old;
    }
    return out;
  }

  /** Take a document() in: its map types, then its entries (all or nothing, checked like any registration). */
  function load(doc) {
    if (!isObj(doc) || doc.$axf !== ASSET_MAPS_CONTRACT) return { ok: false, problems: [`not an ${ASSET_MAPS_CONTRACT} document`], refs: [] };
    const problems = [];
    for (const raw of list(doc.types)) { const r = defineMap(raw); if (!r.ok) problems.push(...r.problems); }
    if (problems.length) return { ok: false, problems, refs: [] };
    const all = Object.entries(isObj(doc.maps) ? doc.maps : {}).flatMap(([mapId, own]) => list(own).filter(isObj).map((e) => ({ ...e, map: mapId })));
    const r = all.length ? register(all) : { ok: true, problems: [], refs: [] };
    if (r.ok && isObj(doc.renamed)) {
      for (const [mapId, old] of Object.entries(doc.renamed)) {
        if (!types.has(mapId) || !isObj(old)) continue;
        for (const [w, to] of Object.entries(old)) if (bucket(entries, mapId).has(to) && !bucket(entries, mapId).has(w)) bucket(aliases, mapId).set(w, to);
      }
    }
    return r;
  }

  const api = Object.freeze({
    contract: ASSET_MAP_CONTRACT,
    defineMap, adoptAssetTypes, register, removeOwner,
    map, mapOfMaps,
    /** The map types, in definition order. */
    types: () => [...types.values()],
    /** The entry a ref names (a renamed id still finds it), or null. */
    get: (ref) => resolve(ref)?.entry ?? null,
    /** `{ ref, entry, part }` with the ref as it is spelled today, or null. */
    resolve,
    has: (ref) => !!resolve(ref),
    /** The named parts of an asset. */
    partsOf: (ref) => resolve(ref)?.entry.parts ?? [],
    /** The assets an asset shows inside it, resolved; one that is in no map is left out (check() names it). */
    holdsOf: (ref) => (resolve(ref)?.entry.holds ?? []).map((h) => resolve(h)?.entry).filter(Boolean),
    tokensOf, within, check, document, load,
    /** Goes up by one with every change: a port redraws when it moves. */
    version: () => version,
  });
  if (from) {
    const r = load(from);
    if (!r.ok) throw new Error(`${ASSET_MAPS_CONTRACT}: the document does not load: ${r.problems.join('; ')}`);
  }
  return api;
}

/* ================================================================== ids never change: what a change dropped */

/**
 * Two document()s compared, the older first: every id the newer one no longer answers to. `gone` = an asset (or a
 * part, `<map>:<id>#<part>`) that is neither there nor renamed; `maps` = a map type that went away. An asset whose
 * owner was uninstalled goes with it, so pass `owners` (the owners still installed) to count only theirs. Empty = no
 * id changed.
 */
export function assetMapDrift(before, after, { owners } = {}) {
  const gone = []; const maps = [];
  const next = createAssetMaps();
  const loaded = isObj(after) ? next.load(after) : { ok: false, problems: ['no document'] };
  if (!loaded.ok) return { ok: false, gone, maps, problems: loaded.problems };
  for (const type of list(before?.types)) if (isObj(type) && !next.types().some((x) => x.id === type.id)) maps.push(type.id);
  for (const [mapId, own] of Object.entries(isObj(before?.maps) ? before.maps : {})) {
    for (const e of list(own).filter(isObj)) {
      if (owners && !owners.includes(e.owner)) continue;
      const names = [e.id, ...list(e.was)];
      const now = names.map((n) => next.get(assetRef(mapId, n))).find(Boolean);
      if (!now) { gone.push(assetRef(mapId, e.id)); continue; }
      for (const n of names) if (!next.has(assetRef(mapId, n))) gone.push(assetRef(mapId, n));
      for (const p of list(e.parts).filter(isObj)) for (const n of [p.id, ...list(p.was)]) if (!next.has(assetRef(mapId, now.id, n))) gone.push(assetRef(mapId, e.id, n));
    }
  }
  for (const [mapId, old] of Object.entries(isObj(before?.renamed) ? before.renamed : {})) {
    for (const w of Object.keys(isObj(old) ? old : {})) if (next.types().some((x) => x.id === mapId) && !next.has(assetRef(mapId, w)) && !owners) gone.push(assetRef(mapId, w));
  }
  const all = uniq(gone).sort();
  return { ok: !all.length && !maps.length, gone: all, maps: maps.sort(), problems: [] };
}

/** What is wrong with a document() as it stands (empty = sound): its shape, every entry, and the refs between them. */
export function assetMapErrors(doc) {
  const maps = createAssetMaps();
  const r = maps.load(doc);
  return r.ok ? maps.check() : r.problems;
}
