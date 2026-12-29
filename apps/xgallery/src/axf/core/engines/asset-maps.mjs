/**
 * asset-maps@1: the framework's maps (Build Studio rule "Every interface is an asset, in the skins' asset map", Dec 2026).
 *
 * One map for each type of asset (apps, pages, settings pages, dialogs, pop-ups, menus, nav menus, toolbars, icons,
 * logos, banners, badges, and every type the asset@1 registry adds later) and one map of maps that lists them all.
 * The token map (token-map@1) is one of the maps. The map of maps is what a skin reads: `skinRead()` hands a skin
 * every map with every asset, its parts and the tokens that style them, and `skinRefErrors()` says which of the refs
 * a skin names are in no map (a skin may only change what a map lists).
 *
 * This file assembles; the shape, the ids and the rules of one map live in asset-map.mjs (asset-map@1), which this
 * builds on and never copies. Nothing is listed here that a registry already says: the map types come from
 * asset-map.mjs (`ASSET_MAP_TYPES`) plus one per asset@1 type in framework/schemas/asset-types.json, the token map from
 * framework/schemas/token-registry.json, and the framework's own assets from framework/assets (passed in).
 *
 * Pure: no IO. The caller reads the two schema files and the asset files and passes them in; where the document is
 * kept is the caller's business (axHub). Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

import { ASSET_ID, ASSET_MAPS_CONTRACT, ASSET_MAP_TYPES, TOKEN_MAP_TYPE, assetRef, createAssetMaps, parseAssetRef } from './asset-map.mjs';

export { ASSET_MAPS_CONTRACT };

/** The maps every framework set must have, whatever the registries say (the rule names them). Order = the map of maps. */
export const REQUIRED_MAPS = Object.freeze(ASSET_MAP_TYPES.map((t) => t.id));

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The map an asset@1 type's assets land in ('' = none). `maps` = an engine from createAssetMaps / createFrameworkMaps. */
export function mapForAssetType(maps, assetType) {
  return maps.types().find((t) => t.assetTypes.includes(assetType))?.id ?? '';
}

/**
 * The framework's own asset@1 files as entries to register: each lands in the map its type goes to, owner
 * `framework`, labelled with its name. `assets` = parsed asset@1 documents ({ type, id, name }). Answers
 * `{ entries, skipped }`; skipped = files that are not asset@1, have no map, or an id a map can't take, with why.
 */
export function frameworkAssetEntries(maps, assets) {
  const entries = []; const skipped = [];
  for (const a of Array.isArray(assets) ? assets : []) {
    const type = isObj(a) ? str(a.type, 60) : ''; const id = isObj(a) ? str(a.id, 120) : '';
    const at = `${type || '?'}/${id || '?'}`;
    if (!isObj(a) || a.$axf !== 'asset@1' || !type || !id) { skipped.push({ asset: at, why: 'not an asset@1 document with a type and an id' }); continue; }
    const map = mapForAssetType(maps, type);
    if (!map) { skipped.push({ asset: at, why: `asset type "${type}" has no map` }); continue; }
    if (!ASSET_ID.test(id)) { skipped.push({ asset: at, why: 'the id is not lower-case words joined by "." or "-"' }); continue; }
    entries.push({ map, id, label: str(a.name, 120) || id, owner: 'framework', asset: { type, id } });
  }
  return { entries, skipped };
}

/**
 * The framework's set of maps: every starting map, one map per registered asset type (`assetTypes` =
 * asset-types.json → `types`), the complete token map (`tokens` = token-registry.json → `tokens`) and, when given,
 * the framework's own asset files registered in their maps (`assets`). `from` = a stored document to start from.
 * Answers `{ maps, problems, skipped }`; problems = anything check() or the registrations found.
 */
export function createFrameworkMaps({ assetTypes, tokens = [], assets, from } = {}) {
  const maps = createAssetMaps({ tokens, from });
  const problems = [];
  if (assetTypes !== undefined) {
    const r = maps.adoptAssetTypes(assetTypes);
    problems.push(...r.problems);
  }
  let skipped = [];
  if (assets !== undefined) {
    const f = frameworkAssetEntries(maps, assets);
    skipped = f.skipped;
    const fresh = f.entries.filter((e) => !maps.has(assetRef(e.map, e.id)) || maps.get(assetRef(e.map, e.id)).owner === 'framework');
    if (fresh.length) { const r = maps.register(fresh); problems.push(...r.problems); }
  }
  for (const t of Array.isArray(tokens) ? tokens : []) {
    const id = isObj(t) ? str(t.id, 120) : '';
    if (id && !maps.has(assetRef(TOKEN_MAP_TYPE, id))) problems.push(`token ${id} is in the token registry but not in the token map`);
  }
  problems.push(...maps.check());
  return { maps, problems, skipped };
}

/**
 * What is wrong with a map of maps (empty = sound): a map the rule names missing, a registered asset type with no
 * map, the token map not the last word on tokens (fewer tokens than the registry has), two maps with one id.
 * `mom` = maps.mapOfMaps(); `assetTypes`, `tokens` as for createFrameworkMaps.
 */
export function mapOfMapsErrors(mom, { assetTypes, tokens } = {}) {
  if (!isObj(mom) || mom.$axf !== ASSET_MAPS_CONTRACT || !Array.isArray(mom.maps)) return [`not an ${ASSET_MAPS_CONTRACT} map of maps`];
  const out = [];
  const ids = mom.maps.filter(isObj).map((m) => str(m.id, 60));
  const seen = new Set();
  for (const id of ids) { if (seen.has(id)) out.push(`map "${id}" is listed twice in the map of maps`); seen.add(id); }
  for (const id of REQUIRED_MAPS) if (!seen.has(id)) out.push(`the map of maps has no ${id} map`);
  for (const type of Object.keys(isObj(assetTypes) ? assetTypes : {})) {
    if (!mom.maps.some((m) => isObj(m) && Array.isArray(m.assetTypes) && m.assetTypes.includes(type))) out.push(`asset type "${type}" has no map in the map of maps`);
  }
  const tokenRow = mom.maps.find((m) => isObj(m) && m.id === TOKEN_MAP_TYPE);
  if (tokenRow && tokenRow.source !== 'generated') out.push('the token map is generated from token-map@1, never registered into');
  const registered = new Set((Array.isArray(tokens) ? tokens : []).map((t) => (isObj(t) ? str(t.id, 120) : '')).filter(Boolean));
  if (tokenRow && registered.size && (tokenRow.count ?? 0) < registered.size) out.push(`the token map has ${tokenRow.count ?? 0} tokens, the registry ${registered.size}`);
  return out;
}

/**
 * What a skin reads: the map of maps, and every map in it with its assets, each asset's parts and the tokens that
 * style the asset and each part. Refs are what a skin names to change something (`<map>:<id>`, `<map>:<id>#<part>`,
 * `token:<--fx-…>`). `opts.maps` narrows it to some maps; `opts.tokens: false` leaves the token map's 1500-odd rows
 * out (its row still shows in the map of maps).
 */
export function skinRead(maps, opts = {}) {
  const only = Array.isArray(opts.maps) ? new Set(opts.maps) : null;
  const mom = maps.mapOfMaps();
  const out = { $axf: ASSET_MAPS_CONTRACT, maps: mom.maps, read: {} };
  for (const row of mom.maps) {
    if (only && !only.has(row.id)) continue;
    if (row.id === TOKEN_MAP_TYPE && opts.tokens === false) continue;
    const m = maps.map(row.id);
    out.read[row.id] = m.entries.map((e) => {
      const ref = assetRef(row.id, e.id);
      if (row.id === TOKEN_MAP_TYPE) return { ref, label: e.label, element: e.meta.element ?? null, state: e.meta.state ?? 'any', scheme: e.meta.scheme ?? 'both' };
      return {
        ref, label: e.label, owner: e.owner, in: e.in, holds: [...e.holds], tokens: maps.tokensOf(ref),
        parts: e.parts.map((p) => ({ ref: assetRef(row.id, e.id, p.id), label: p.label, tokens: maps.tokensOf(assetRef(row.id, e.id, p.id)) })),
      };
    });
  }
  return out;
}

/**
 * The refs a skin names that are in no map (empty = it changes only what the maps list). `refs` = ref strings
 * (`dialog:amber-signature`, `toolbar:x#save`, `token:--fx-accent`). A renamed id still counts (the map answers to
 * it). Each problem names the ref.
 */
export function skinRefErrors(maps, refs) {
  const out = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const r = parseAssetRef(ref);
    if (!r) { out.push(`"${ref}" is not a ref (<map>:<id> or <map>:<id>#<part>)`); continue; }
    if (!maps.types().some((t) => t.id === r.map)) { out.push(`${ref}: there is no ${r.map} map in the map of maps`); continue; }
    if (!maps.has(ref)) out.push(r.part ? `${ref}: the ${r.map}:${r.id} asset has no part "${r.part}"` : `${ref}: not in the ${r.map} map`);
  }
  return out;
}
