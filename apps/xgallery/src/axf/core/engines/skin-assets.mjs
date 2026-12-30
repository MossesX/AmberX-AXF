/**
 * skin-assets@1: the look is a skin plus a colour theme, and nothing else (build "the look is only a skin plus a
 * colour theme", Fable, Dec 2026).
 *
 * A place draws one skin and the colour theme picked inside it (skin-rules.mjs, skin-modes.mjs). The bundle types
 * that used to sit beside the skin are retired (retired-assets-archive.mjs) and what each did is folded into the
 * skin here:
 *
 *   design package   a whole look → a skin of the same id. Its four themes are the skin's sections (`layoutTheme`,
 *                    `colorTheme`, `styleTheme`, `behaviorTheme`), its extra slots the skin's `assets`, its spacing /
 *                    hidden / settings the skin's `extras`. A style package it named is folded in on the way.
 *   style package    one matched set of controls → the member controls become `assets` of the skin that named it.
 *                    The skin's own assets win (the same order the runtime applied them in). On its own, a style
 *                    package is a partial skin: assets only.
 *   trim             slots, style parts and settings laid over a look → the skin's `assets`, `parts` and
 *                    `extras.settings`; a trim is the later layer, so it wins over what the skin had. (No trim
 *                    shipped in this checkout; the shape read here is the open one: `slots`, `parts`, `settings`.)
 *
 * Every folded skin ships a light and a dark colour theme (`colorThemes`, skin-modes@1): the package's own theme
 * fills its scheme, the other comes from `ctx.pairs`, a day / night or light / dark name twin, or `ctx.fallback`;
 * a pair that can't be completed is a reported problem, never a silent gap.
 *
 * Readers: the shell and every plugin read a look as `{ skin, colorTheme }` only (`LOOK_TYPES`, `lookOf`); a
 * reader that names a retired type gets one plain line per name from `lookReadProblems`, and a stored reference to
 * a retired type is rewritten by `foldLookRef` / `foldSlots`.
 *
 * Pure: no file system, no runtime. Plain JS so the CLI, the build engine, the console server and the runtime fold
 * the same way. Kotlin twin deferred (spec/PORTING.md; Android is on hold).
 */
import { SKIN_NEVER, SKIN_SECTIONS, SKIN_SECTION_FIELDS } from './skin-rules.mjs';
import { SKIN_SCHEMES } from './skin-modes.mjs';
import { assetRef, parseAssetRef } from './asset-map.mjs';
import { DEFAULT_SETTINGS_KNOWN, DEFAULT_SETTINGS_LAYOUT, defaultSettingsLayoutOf } from './default-settings.mjs';

export const SKIN_ASSETS_CONTRACT = 'skin-assets@1';
/** The only asset types a look names: the skin, and the colour theme picked inside it. */
export const LOOK_TYPES = ['skin', 'color-theme'];
/** The retired types a skin absorbs. */
export const FOLDED_TYPES = ['design-package', 'style-package', 'trim', 'appearance-package'];
/** Retired types that were a whole look: one of these reads as the skin of the same id. */
export const FOLDED_WHOLE_LOOKS = ['design-package', 'appearance-package'];
/**
 * The control types a style package set (its `members` in the registry when it was retired). Kept here because the
 * type has left the registry; a caller with another list passes `ctx.members`.
 */
export const STYLE_PACKAGE_CONTROLS = ['button', 'container', 'slider', 'dialog', 'popup', 'tab-group', 'gauge', 'meter'];

const ID = /^[a-z0-9][a-z0-9-]*$/;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v) => typeof v === 'string' && ID.test(v);
const SECTION_TYPES = Object.values(SKIN_SECTIONS);
/** What a skin's `assets` never hold: the slots a skin never sets, the four sections (own fields) and the retired types. */
const NOT_ASSETS = [...SKIN_NEVER, ...SECTION_TYPES, ...FOLDED_TYPES];
const SPACINGS = ['tight', 'compact', 'regular'];

export const isLookType = (type) => LOOK_TYPES.includes(type);
export const isFoldedType = (type) => FOLDED_TYPES.includes(type);

/** slot → asset id, ids only, nothing a skin's `assets` may not hold. */
function assetMap(raw) {
  const out = {};
  if (isObj(raw)) for (const [k, v] of Object.entries(raw)) if (isId(k) && isId(v) && !NOT_ASSETS.includes(k)) out[k] = v;
  return out;
}
/** A list of assets or an id → asset / data map, as an id → data map. */
function dataById(list) {
  const out = new Map();
  if (Array.isArray(list)) { for (const a of list) if (isObj(a) && isId(a.id)) out.set(a.id, isObj(a.data) ? a.data : {}); }
  else if (isObj(list)) for (const [id, a] of Object.entries(list)) if (isId(id) && isObj(a)) out.set(id, isObj(a.data) ? a.data : a);
  return out;
}

/* ---------------------------------------------------------------- the look: a skin plus a colour theme */

/**
 * The look of a place, read the only way it is read now: `{ skin, colorTheme }`. `skin` = the skin asset (or its id
 * with `data`), `pick` = the colour theme picked inside it ('' = the skin's own). Null when there is no skin.
 */
export function lookOf(skin, pick = '') {
  const id = isObj(skin) && isId(skin.id) ? skin.id : '';
  if (!id) return null;
  const own = isId(skin.data?.colorTheme) ? skin.data.colorTheme : '';
  return { skin: id, colorTheme: isId(pick) ? pick : own };
}

/** A stored look kept to its two fields; anything else it carried is dropped. Null when it names no skin. */
export function normalizeLook(raw) {
  if (!isObj(raw) || !isId(raw.skin)) return null;
  return { skin: raw.skin, colorTheme: isId(raw.colorTheme) ? raw.colorTheme : '' };
}

/**
 * A reference to a look asset, folded: `{ type, id, folded, note }`. A design / appearance package reads as the skin
 * of the same id; a style package or a trim has no stand-alone successor (`type: ''`: it is part of a skin now).
 * Skins and colour themes pass through.
 */
export function foldLookRef(type, id) {
  if (isLookType(type)) return { type, id, folded: false, note: '' };
  if (FOLDED_WHOLE_LOOKS.includes(type)) return { type: 'skin', id, folded: true, note: `${type} "${id}" reads as the skin "${id}"` };
  if (isFoldedType(type)) return { type: '', id: '', folded: true, note: `${type} "${id}" is part of a skin now; nothing picks one on its own` };
  return { type, id, folded: false, note: '' };
}

/**
 * The asset types a reader (the shell, a plugin, an app) names for its look, checked: one line per retired type it
 * still reads. `types` = the type ids found in the reader's code or manifest. Empty = it reads only skins and
 * colour themes for the look (other, non-look asset types are not this engine's business).
 */
export function lookReadProblems(reader, types) {
  const out = [];
  for (const t of new Set(types ?? [])) if (isFoldedType(t)) out.push(`${reader}: reads the retired asset type "${t}"; a look is a skin plus a colour theme (${LOOK_TYPES.join(', ')})`);
  return out.sort();
}

/* ---------------------------------------------------------------- folding the retired types into a skin */

/** The member controls a style package sets: slot → asset id, members only, in member order. */
export function stylePackageAssets(data, members = STYLE_PACKAGE_CONTROLS) {
  const slots = isObj(data) && isObj(data.slots) ? data.slots : {};
  const out = {};
  for (const t of members) if (isId(slots[t]) && !NOT_ASSETS.includes(t)) out[t] = slots[t];
  return out;
}

/** A skin with a style package folded in: the package's controls under the skin's own assets (the skin wins). */
export function foldStylePackage(skin, data, members = STYLE_PACKAGE_CONTROLS) {
  const base = isObj(skin) ? skin : {};
  return { ...base, assets: { ...stylePackageAssets(data, members), ...assetMap(base.assets) } };
}

/**
 * A skin with a trim folded in. A trim is the later layer, so it wins: `slots` over the skin's assets, `parts` over
 * the skin's parts (token by token), `settings` over the skin's `extras.settings`.
 */
export function foldTrim(skin, data) {
  const base = isObj(skin) ? skin : {};
  const d = isObj(data) ? data : {};
  const out = { ...base, assets: { ...assetMap(base.assets), ...assetMap(d.slots) } };
  if (isObj(d.parts)) {
    const parts = { ...(isObj(base.parts) ? base.parts : {}) };
    for (const [type, values] of Object.entries(d.parts)) if (isId(type) && isObj(values)) parts[type] = { ...(isObj(parts[type]) ? parts[type] : {}), ...values };
    if (Object.keys(parts).length) out.parts = parts;
  }
  if (isObj(d.settings) && Object.keys(d.settings).length) {
    const extras = isObj(base.extras) ? base.extras : {};
    out.extras = { ...extras, settings: { ...(isObj(extras.settings) ? extras.settings : {}), ...d.settings } };
  }
  return out;
}

/** Day / night and light / dark name twins: `saffron-day` ↔ `saffron-night`, `x-light` ↔ `x-dark`, `x` ↔ `x-night` / `x-dark`. */
function nameTwins(id, want) {
  const swaps = want === 'dark' ? [['-day', '-night'], ['-light', '-dark']] : [['-night', '-day'], ['-dark', '-light']];
  const out = [];
  for (const [from, to] of swaps) {
    if (id.endsWith(from)) out.push(id.slice(0, -from.length) + to, id.slice(0, -from.length));
    else out.push(id + to);
  }
  return out;
}

/**
 * The light / dark pair for a colour theme: `{ pair: { light, dark }, problems }`. The theme fills its own scheme;
 * the other side is, in order, `ctx.pairs[id]`, a name twin that ships with the other scheme, `ctx.fallback[scheme]`.
 * `ctx.colorThemes` = the colour theme assets (their `data.scheme` decides); without them nothing can be paired.
 */
export function colorPairOf(themeId, ctx = {}) {
  const themes = dataById(ctx.colorThemes);
  const schemeOf = (id) => (themes.has(id) && SKIN_SCHEMES.includes(themes.get(id).scheme) ? themes.get(id).scheme : '');
  const pair = { light: '', dark: '' };
  const problems = [];
  const own = schemeOf(themeId);
  if (!isId(themeId)) return { pair, problems: ['no colour theme'] };
  if (!own) return { pair, problems: [`colour theme "${themeId}" does not ship or declares no scheme`] };
  pair[own] = themeId;
  const want = own === 'light' ? 'dark' : 'light';
  const tries = [isObj(ctx.pairs) ? ctx.pairs[themeId] : '', ...nameTwins(themeId, want), isObj(ctx.fallback) ? ctx.fallback[want] : ''];
  const other = tries.find((id) => isId(id) && schemeOf(id) === want) ?? '';
  if (other) pair[want] = other;
  else problems.push(`no ${want} colour theme to pair with "${themeId}" (name one in pairs, or give a fallback)`);
  return { pair, problems };
}

/**
 * A design package's data as skin data: `{ skin, folded, problems }`.
 *
 *   `ctx.stylePackages`  the style package assets (a list, or id → asset / data): the one the package names in
 *                        `extras.slots["style-package"]` is folded in, under the package's own extra slots
 *   `ctx.members`        the style package member controls (default `STYLE_PACKAGE_CONTROLS`)
 *   `ctx.colorThemes`, `ctx.pairs`, `ctx.fallback`   for the light / dark pair (`colorPairOf`)
 *
 * `folded` lists what was absorbed (`style-package:<id>`), `problems` what could not be (a named style package that
 * does not ship, a missing section, an incomplete light / dark pair). The skin draws the same screen the package
 * did: same four themes, same slots, same spacing / hidden / settings.
 */
export function skinFromPackage(data, ctx = {}) {
  const d = isObj(data) ? data : {};
  const x = isObj(d.extras) ? d.extras : {};
  const slots = isObj(x.slots) ? x.slots : {};
  const folded = [];
  const problems = [];

  let assets = assetMap(slots);
  const sp = slots['style-package'];
  if (isId(sp)) {
    const packages = dataById(ctx.stylePackages);
    if (packages.has(sp)) { assets = { ...stylePackageAssets(packages.get(sp), ctx.members), ...assets }; folded.push(`style-package:${sp}`); }
    else problems.push(`style package "${sp}" does not ship; its controls could not be folded in`);
  }
  for (const t of FOLDED_TYPES) if (t !== 'style-package' && isId(slots[t])) problems.push(`extras.slots.${t} "${slots[t]}" names a retired type; dropped`);

  const skin = { layoutTheme: '', colorTheme: '', styleTheme: '' };
  for (const [section, type] of Object.entries(SKIN_SECTIONS)) {
    const field = SKIN_SECTION_FIELDS[section];
    if (isId(d[type])) skin[field] = d[type];
    else if (section !== 'behavior') problems.push(`no ${type}`);
  }
  if (ctx.colorThemes !== undefined) {
    const { pair, problems: pairProblems } = colorPairOf(skin.colorTheme, ctx);
    if (pair.light || pair.dark) skin.colorThemes = pair;
    problems.push(...pairProblems);
  }
  skin.assets = assets;
  const extras = {};
  if (SPACINGS.includes(x.spacing)) extras.spacing = x.spacing;
  if (isObj(x.hidden)) { const hidden = {}; for (const [k, v] of Object.entries(x.hidden)) if (typeof v === 'boolean') hidden[k] = v; if (Object.keys(hidden).length) extras.hidden = hidden; }
  if (isObj(x.settings) && Object.keys(x.settings).length) extras.settings = { ...x.settings };
  if (Object.keys(extras).length) skin.extras = extras;
  return { skin, folded, problems };
}

/** A retired asset's envelope as a skin asset's: same id, name, version, description and author; tagged `skin`. */
function skinEnvelope(asset, data, from) {
  const tags = [...new Set([...(Array.isArray(asset.tags) ? asset.tags.filter((t) => typeof t === 'string') : []), 'skin'])];
  const out = { $axf: 'asset@1', type: 'skin', id: asset.id, name: asset.name ?? asset.id, version: asset.version ?? '1.0.0' };
  if (asset.description) out.description = asset.description;
  if (asset.author) out.author = asset.author;
  out.tags = tags;
  out.data = { ...data, preview: { caption: `Folded from the ${from} "${asset.id}".`, ...(isObj(data.preview) ? data.preview : {}) } };
  return out;
}

/**
 * A whole asset library folded: every design package that has no skin of its id becomes a skin asset.
 *
 *   `lib.skins`, `lib.designPackages`, `lib.stylePackages`, `lib.trims`, `lib.colorThemes`   asset lists
 *   `ctx.pairs`, `ctx.fallback`, `ctx.members`                                               as in `skinFromPackage`
 *
 * Returns `{ skins, skipped, absorbed, problems }`: `skins` = the new skin assets (package order), `skipped` = the
 * packages a skin of the same id already stands for, `absorbed` = the style packages and trims that are now inside
 * a skin (id → the skins holding them), `problems` = one line each, prefixed with the asset id. A style package or
 * trim no skin absorbed is listed in `problems` as unharvested, so nothing disappears unseen.
 */
export function foldLibrary(lib = {}, ctx = {}) {
  const have = new Set((lib.skins ?? []).filter((s) => isObj(s) && isId(s.id)).map((s) => s.id));
  const env = { ...ctx, stylePackages: lib.stylePackages ?? [], colorThemes: lib.colorThemes ?? [] };
  const skins = [];
  const skipped = [];
  const absorbed = {};
  const problems = [];
  const note = (key, skinId) => { (absorbed[key] ??= []).push(skinId); };

  for (const p of lib.designPackages ?? []) {
    if (!isObj(p) || !isId(p.id)) continue;
    const { skin, folded, problems: ps } = skinFromPackage(p.data, env);
    for (const f of folded) note(f, p.id);
    if (have.has(p.id)) { skipped.push({ id: p.id, why: `the skin "${p.id}" already ships` }); continue; }
    for (const line of ps) problems.push(`${p.id}: ${line}`);
    skins.push(skinEnvelope(p, skin, 'design package'));
    have.add(p.id);
  }
  // a trim names the look it trims (`data.skin`, or the older `data.package`): fold it into that skin when this run made it
  for (const t of lib.trims ?? []) {
    if (!isObj(t) || !isId(t.id)) continue;
    const target = isId(t.data?.skin) ? t.data.skin : isId(t.data?.package) ? t.data.package : '';
    const at = skins.findIndex((s) => s.id === target);
    if (at >= 0) { skins[at] = { ...skins[at], data: foldTrim(skins[at].data, t.data) }; note(`trim:${t.id}`, target); }
    else problems.push(`${t.id}: trim ${target ? `of "${target}", a skin this fold did not make` : 'that names no skin'}; left in the archive to harvest`);
  }
  for (const sp of lib.stylePackages ?? []) {
    if (isObj(sp) && isId(sp.id) && !absorbed[`style-package:${sp.id}`]) problems.push(`${sp.id}: style package no design package named; left in the archive to harvest`);
  }
  return { skins, skipped, absorbed, problems };
}

/**
 * A stored slot map (an app-look's `slots`, a manifest's defaults) with every retired type folded out of it:
 * `{ slots, skin, notes }`. A `style-package` entry becomes its member controls, under the slots already there; a
 * `design-package` / `appearance-package` entry is removed and returned as `skin` (the caller switches that skin
 * on, look-migration@1 decides whether it draws the same screen); a `trim` entry is dropped with a note.
 */
export function foldSlots(slots, ctx = {}) {
  const src = isObj(slots) ? slots : {};
  const out = {};
  const notes = [];
  let skin = '';
  for (const [k, v] of Object.entries(src)) if (!isFoldedType(k)) out[k] = v;
  if (isId(src['style-package'])) {
    const packages = dataById(ctx.stylePackages);
    const id = src['style-package'];
    if (packages.has(id)) {
      for (const [t, a] of Object.entries(stylePackageAssets(packages.get(id), ctx.members))) if (!(t in out)) out[t] = a;
      notes.push(`style-package "${id}" → its controls`);
    } else notes.push(`style-package "${id}" does not ship; dropped`);
  }
  for (const t of FOLDED_WHOLE_LOOKS) if (isId(src[t]) && !skin) { skin = src[t]; notes.push(`${t} "${src[t]}" → skin "${src[t]}"`); }
  if (isId(src.trim)) notes.push(`trim "${src.trim}" is part of a skin now; dropped`);
  return { slots: out, skin, notes };
}

/* ---------------------------------------------------------------- skin-layout@1: a skin rearranges what the maps list */

/**
 * A skin changes the layout of a screen, not only its colours, with no code edit: its `arrange` field names mapped
 * assets by their map-of-maps ref (asset-map@1: `settings-page:amberx.app-settings`, `dialog:amberx.skin-preview-sample`)
 * and says how each is laid out:
 *
 *   order      the asset's part ids in the order they are drawn; parts it leaves out follow in map order (nothing
 *              is ever skinned away: a part is reordered, never removed)
 *   direction  `column` (stacked) or `row` (side by side)
 *   align      `start` | `center` | `end` | `stretch` | `between` (how the parts sit on the cross / main axis)
 *   columns    1 to 4: a grid of that many columns (1 = none)
 *   sections   a settings page only: its sections in order, each `{ id, label?, settings? }` (default-settings@1
 *              checks it: every setting kept once, a left-out one put back, a broken one gives the default)
 *   title      a settings page only: the heading (`{app}` is filled in)
 *   schemes    `{ light?, dark? }`: the same fields for one side of the skin only, laid over the ones above
 *
 * A skin may only name what a map lists (`skinArrangeErrors`); a renamed id or part still answers (the map follows
 * `was`). `skinArrangement` resolves one asset for one side; `skinSettingsArrangement` the settings page's layout.
 * Pure, like the rest of this file: the maps engine (asset-map@1) is passed in.
 */
export const SKIN_LAYOUT_CONTRACT = 'skin-layout@1';
/** The skin field that carries it. */
export const SKIN_ARRANGE_FIELD = 'arrange';
export const ARRANGE_DIRECTIONS = Object.freeze(['column', 'row']);
export const ARRANGE_ALIGNS = Object.freeze(['stretch', 'start', 'center', 'end', 'between']);
export const ARRANGE_COLUMNS_MAX = 4;
/** What every asset is laid out as until a skin (or its own entry's `meta.arrange`) says otherwise. */
export const ARRANGE_DEFAULT = Object.freeze({ direction: 'column', align: 'stretch', columns: 1 });
const ARRANGE_FIELDS = ['order', 'direction', 'align', 'columns', 'sections', 'title', 'schemes'];
const SETTINGS_ONLY = ['sections', 'title'];
const SETTINGS_MAP = 'settings-page';

/** The `arrange` field of a skin (an asset, its data, or the field itself). */
function arrangeOf(skin) {
  const d = isObj(skin?.data) ? skin.data : skin;
  return isObj(d?.[SKIN_ARRANGE_FIELD]) ? d[SKIN_ARRANGE_FIELD] : {};
}

/** The skin's raw entry for an asset: the key that names it today or by an old id (the map resolves both). */
function arrangeRaw(maps, arrange, ref) {
  const now = maps.resolve(ref)?.ref;
  if (!now) return null;
  for (const [k, v] of Object.entries(arrange)) if (isObj(v) && maps.resolve(k)?.ref === now) return v;
  return null;
}

/** One side's fields laid over the base ones (`scheme` '' = the base only). */
function sideOf(raw, scheme) {
  if (!isObj(raw)) return {};
  const { schemes, ...base } = raw;
  const side = SKIN_SCHEMES.includes(scheme) && isObj(schemes) && isObj(schemes[scheme]) ? schemes[scheme] : {};
  return { ...base, ...side };
}

/** What is wrong with one set of arrange fields of `ref` (an entry of the maps). */
function fieldErrors(maps, ref, raw, at, nested) {
  const out = [];
  const r = maps.resolve(ref);
  for (const k of Object.keys(raw)) {
    if (!ARRANGE_FIELDS.includes(k) || (nested && k === 'schemes')) out.push(`${at}: "${k}" is not a layout field (${ARRANGE_FIELDS.filter((f) => !nested || f !== 'schemes').join(', ')})`);
  }
  if (raw.order !== undefined) {
    if (!Array.isArray(raw.order)) out.push(`${at}: order is a list of part ids`);
    else for (const p of raw.order) if (!maps.has(assetRef(r.entry.map, r.entry.id, String(p)))) out.push(`${at}: order names "${p}", which is not a part of ${r.ref} in its map`);
  }
  if (raw.direction !== undefined && !ARRANGE_DIRECTIONS.includes(raw.direction)) out.push(`${at}: direction is ${ARRANGE_DIRECTIONS.join(' or ')}`);
  if (raw.align !== undefined && !ARRANGE_ALIGNS.includes(raw.align)) out.push(`${at}: align is ${ARRANGE_ALIGNS.join(', ')}`);
  if (raw.columns !== undefined && !(Number.isInteger(raw.columns) && raw.columns >= 1 && raw.columns <= ARRANGE_COLUMNS_MAX)) out.push(`${at}: columns is a whole number from 1 to ${ARRANGE_COLUMNS_MAX}`);
  for (const k of SETTINGS_ONLY) if (raw[k] !== undefined && r.entry.map !== SETTINGS_MAP) out.push(`${at}: ${k} is for a settings page only`);
  if (raw.title !== undefined && (typeof raw.title !== 'string' || !raw.title.trim())) out.push(`${at}: title is plain words`);
  if (raw.sections !== undefined && r.entry.map === SETTINGS_MAP) {
    if (!Array.isArray(raw.sections) || !raw.sections.length) out.push(`${at}: sections is a list of { id, label?, settings? }`);
    else {
      const base = defaultSettingsLayoutOf(r.entry);
      const seen = new Set();
      for (const s of raw.sections) {
        const id = isObj(s) ? s.id : '';
        if (!isId(id) || seen.has(id)) { out.push(`${at}: a section needs an id of its own (lower-case kebab)`); continue; }
        seen.add(id);
        if (!base.sections.some((b) => b.id === id) && !(typeof s.label === 'string' && s.label.trim())) out.push(`${at}: section "${id}" is new, so it needs a label`);
        for (const key of Array.isArray(s.settings) ? s.settings : []) if (!DEFAULT_SETTINGS_KNOWN.includes(key)) out.push(`${at}: section "${id}" names "${key}", which is not a setting of the page`);
      }
    }
  }
  return out;
}

/**
 * What is wrong with a skin's `arrange` (empty = it changes only what the maps list, the way they allow). `maps` =
 * an asset-map@1 engine with the screens registered (createFrameworkMaps + the app's own entries).
 */
export function skinArrangeErrors(maps, skin) {
  const out = [];
  const d = isObj(skin?.data) ? skin.data : skin;
  if (isObj(d) && d[SKIN_ARRANGE_FIELD] !== undefined && !isObj(d[SKIN_ARRANGE_FIELD])) return [`${SKIN_ARRANGE_FIELD} is { "<map>:<id>": { order, direction, align, columns, … } }`];
  const now = new Set();
  for (const [ref, raw] of Object.entries(arrangeOf(skin))) {
    const at = `${SKIN_ARRANGE_FIELD}["${ref}"]`;
    const r = parseAssetRef(ref);
    if (!r || r.part) { out.push(`${at}: not a ref to an asset (<map>:<id>)`); continue; }
    if (!maps.types().some((t) => t.id === r.map)) { out.push(`${at}: there is no ${r.map} map in the map of maps`); continue; }
    const hit = maps.resolve(ref);
    if (!hit) { out.push(`${at}: not in the ${r.map} map`); continue; }
    if (r.map === 'token') { out.push(`${at}: a token is set by a theme, not laid out`); continue; }
    if (now.has(hit.ref)) { out.push(`${at}: ${hit.ref} is laid out twice`); continue; }
    now.add(hit.ref);
    if (!isObj(raw)) { out.push(`${at}: is { order, direction, align, columns, … }`); continue; }
    out.push(...fieldErrors(maps, ref, raw, at, false));
    if (raw.schemes !== undefined) {
      if (!isObj(raw.schemes)) out.push(`${at}: schemes is { light?, dark? }`);
      else for (const [s, side] of Object.entries(raw.schemes)) {
        if (!SKIN_SCHEMES.includes(s)) out.push(`${at}: schemes.${s} is not a side (${SKIN_SCHEMES.join(', ')})`);
        else if (!isObj(side)) out.push(`${at}: schemes.${s} is { order, direction, align, columns, … }`);
        else out.push(...fieldErrors(maps, ref, side, `${at}.schemes.${s}`, true));
      }
    }
  }
  return out;
}

/**
 * How one mapped asset is laid out under a skin, on one side (`scheme` = light | dark; '' = the base fields only):
 * `{ $axf, ref, scheme, order, direction, align, columns, skinned }`. `order` = every part of the asset, the skin's
 * first, then the rest in map order; unsound fields fall back to the asset's own `meta.arrange`, then the default.
 * `skinned` = the skin changed something. Null when the ref is in no map.
 */
export function skinArrangement(maps, skin, ref, scheme = '') {
  const hit = maps.resolve(ref);
  if (!hit || hit.part) return null;
  const own = isObj(hit.entry.meta?.arrange) ? hit.entry.meta.arrange : {};
  const ids = hit.entry.parts.map((p) => p.id);
  const lay = (raw) => {
    const first = [];
    for (const p of Array.isArray(raw.order) ? raw.order : []) {
      const id = maps.resolve(assetRef(hit.entry.map, hit.entry.id, String(p)))?.part?.id;
      if (id && !first.includes(id)) first.push(id);
    }
    const pick = (k, ok) => (ok(raw[k]) ? raw[k] : ok(own[k]) ? own[k] : ARRANGE_DEFAULT[k]);
    return {
      order: [...first, ...ids.filter((id) => !first.includes(id))],
      direction: pick('direction', (v) => ARRANGE_DIRECTIONS.includes(v)),
      align: pick('align', (v) => ARRANGE_ALIGNS.includes(v)),
      columns: pick('columns', (v) => Number.isInteger(v) && v >= 1 && v <= ARRANGE_COLUMNS_MAX),
    };
  };
  const skinned = lay(sideOf(arrangeRaw(maps, arrangeOf(skin), ref), scheme));
  const plain = lay({});
  return { $axf: SKIN_LAYOUT_CONTRACT, ref: hit.ref, scheme: SKIN_SCHEMES.includes(scheme) ? scheme : '', ...skinned, skinned: JSON.stringify(skinned) !== JSON.stringify(plain) };
}

/**
 * The settings page's layout under a skin, on one side: the asset's own layout (its entry's `meta.layout`) with the
 * skin's `sections` and `title` laid over it, checked by default-settings@1 (every setting kept once; a broken one
 * gives the page's own layout). `ref` = the settings-page asset; `known` = the setting keys a port draws. Answers
 * `{ layout, arrangement }`; null when the ref is not a settings page in the maps.
 */
export function skinSettingsArrangement(maps, skin, ref, scheme = '', known = DEFAULT_SETTINGS_KNOWN) {
  const hit = maps.resolve(ref);
  if (!hit || hit.part || hit.entry.map !== SETTINGS_MAP) return null;
  const own = defaultSettingsLayoutOf(hit.entry, known);
  const raw = sideOf(arrangeRaw(maps, arrangeOf(skin), ref), scheme);
  let layout = own;
  if (Array.isArray(raw.sections) && raw.sections.length) {
    const sections = raw.sections.filter(isObj).map((s) => {
      const had = own.sections.find((b) => b.id === s.id);
      return { id: s.id, label: typeof s.label === 'string' && s.label.trim() ? s.label : had?.label ?? '', settings: Array.isArray(s.settings) ? s.settings : had ? [...had.settings] : [] };
    });
    // a setting another section claims leaves its old one; the checker puts back anything left out
    const tried = defaultSettingsLayoutOf({ title: own.title, text: own.text, sections }, known);
    if (tried !== DEFAULT_SETTINGS_LAYOUT || own === DEFAULT_SETTINGS_LAYOUT) layout = tried;
  }
  if (typeof raw.title === 'string' && raw.title.trim()) layout = { ...layout, title: raw.title.trim() };
  return { layout, arrangement: skinArrangement(maps, skin, ref, scheme) };
}
