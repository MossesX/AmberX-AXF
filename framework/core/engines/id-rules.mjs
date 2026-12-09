/**
 * named-asset@1 — every UI element is a named asset (build named-asset-rule).
 *
 * Two things every validator shares, both read from the type registry (schemas/asset-types.json):
 *
 *   The id rule. A namespaced id is `<ns>.<type>.<name>` (axf.button.save, axf.toolbar.editor): three or more dotted
 *   lowercase segments, 96 characters at most. The registry's top-level `idRule` holds the pattern, either as a string
 *   or as `{ pattern }`; a registry without one uses DEFAULT_ID_RULE. An id is VALID when it matches the envelope's
 *   `idPattern` (the bare ids every asset had before the rule) OR the id rule. A valid id that is not namespaced is a
 *   WARNING, not an error, until the switch flips (the build's "flip the switch" step turns it into an error for apps
 *   on the new framework version; `idWarnings` is the one place that changes). The type segment of a namespaced id
 *   must be the asset's own type: a mismatch is an error from day one, it is never right.
 *
 *   The tier. `element` assets are single controls (button, slider, toggle, input, icon, label); `parent` assets hold
 *   other assets in slots (toolbar, menus, dialog, container, window). A type's registry entry says which with
 *   `tier`; a type that does not say falls back to DEFAULT_TIERS, and a type in neither has no tier (null): themes,
 *   layouts, packages and the like are not part of the two-tier rule. The registry stays open: a type registered
 *   later declares its own tier and nothing here lists it.
 *
 * Pure: no DOM, no runtime, no file access (the caller passes the registry). The reference engine for
 * core/validate.ts and cli/build-engine.mjs. The Kotlin validator accepts namespaced ids and checks the type segment; its warnings and
 * `assetTier` twin are deferred (framework/spec/PORTING.md).
 * Golden outputs: framework/spec/fixtures/validation.json (cases `id-*` and `tier-*`).
 */

export const NAMED_ASSET_CONTRACT = 'named-asset@1';
export const ASSET_TIERS = ['element', 'parent'];
export const ID_RULE_MAX = 96;
/** `<ns>.<type>.<name>`: at least three dotted segments of lowercase letters, digits and dashes, starting with a letter. */
export const DEFAULT_ID_RULE = `^(?=.{5,${ID_RULE_MAX}}$)[a-z][a-z0-9-]*(\\.[a-z0-9][a-z0-9-]*){2,}$`;
export const ID_RULE_EXAMPLE = 'axf.button.save';
/** Tiers of the types the rule names, used only while a registry entry does not declare `tier` itself. */
export const DEFAULT_TIERS = {
  button: 'element', slider: 'element', toggle: 'element', input: 'element', icon: 'element', label: 'element',
  toolbar: 'parent', menu: 'parent', 'nav-menu': 'parent', 'app-menu': 'parent', 'context-menu': 'parent',
  dialog: 'parent', container: 'parent', window: 'parent',
};

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const compiled = new Map();
const regex = (pattern) => {
  let re = compiled.get(pattern);
  if (!re) { re = new RegExp(pattern); compiled.set(pattern, re); }
  return re;
};

/** The id rule pattern in force for a registry: its `idRule` (string or `{ pattern }`), else the default. */
export function idRuleOf(spec) {
  const rule = isObj(spec) ? spec.idRule : undefined;
  if (typeof rule === 'string' && rule) return rule;
  if (isObj(rule) && typeof rule.pattern === 'string' && rule.pattern) return rule.pattern;
  return DEFAULT_ID_RULE;
}

/** True when the id is namespaced (`<ns>.<type>.<name>`). */
export function isNamespacedId(spec, id) {
  return typeof id === 'string' && regex(idRuleOf(spec)).test(id);
}

/** True when the id is a bare id (the envelope's `idPattern`). */
export function isBareId(spec, id) {
  const pattern = isObj(spec) && isObj(spec.envelope) ? spec.envelope.idPattern : undefined;
  return typeof id === 'string' && typeof pattern === 'string' && regex(pattern).test(id);
}

/** Errors for an asset id: it must be a bare id or a namespaced one. The message is the one every port already has. */
export function idErrors(spec, id) {
  if (isBareId(spec, id) || isNamespacedId(spec, id)) return [];
  return [`"id" must match ${spec.envelope.idPattern}`];
}

/**
 * The parts of a namespaced id, or null for anything else (a bare id has no parts). The name is the last segment, the
 * type the one before it, and the namespace everything in front (so a namespace may itself be dotted).
 */
export function idParts(spec, id) {
  if (!isNamespacedId(spec, id)) return null;
  const segments = id.split('.');
  return { ns: segments.slice(0, -2).join('.'), type: segments[segments.length - 2], name: segments[segments.length - 1] };
}

/** The name segment of an id: the last segment of a namespaced id, the id itself when it is bare. An asset's file is `<name>.json`. */
export function idName(spec, id) {
  return idParts(spec, id)?.name ?? (typeof id === 'string' ? id : '');
}

/** Errors for a namespaced id whose type segment is not the asset's type (axf.slider.save on a button). A bare id has none. */
export function idTypeErrors(spec, type, id) {
  const parts = idParts(spec, id);
  if (!parts || typeof type !== 'string' || parts.type === type) return [];
  return [`"id" names type "${parts.type}" but the asset is a "${type}" (<ns>.<type>.<name>)`];
}

/** Warnings for an asset id: valid, but not namespaced yet. An invalid id is an error and gets no warning. */
export function idWarnings(spec, id) {
  if (!isBareId(spec, id) || isNamespacedId(spec, id)) return [];
  return [`"id" should be a namespaced id (<ns>.<type>.<name>, e.g. ${ID_RULE_EXAMPLE}): ${idRuleOf(spec)}`];
}

/** The tier of an asset type: the registry entry's `tier`, else the default for the types the rule names, else null. */
export function tierOf(spec, type) {
  if (typeof type !== 'string') return null;
  const types = isObj(spec) && isObj(spec.types) ? spec.types : {};
  const declared = Object.hasOwn(types, type) && isObj(types[type]) ? types[type].tier : undefined;
  if (ASSET_TIERS.includes(declared)) return declared;
  // an unregistered type has no tier, whatever its name
  if (!Object.hasOwn(types, type)) return null;
  return Object.hasOwn(DEFAULT_TIERS, type) ? DEFAULT_TIERS[type] : null;
}
