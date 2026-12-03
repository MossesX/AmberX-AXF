// plugin.json validation. Pure: takes the parsed JSON, returns a normalised
// manifest plus every problem found, never throws on bad input.

import { isPlainObject, parseVersion, isValidRange } from './util.mjs';

export const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const CONTRIBUTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
export const MENU_IDS = Object.freeze(['nav', 'app', 'context']);

/** Contribution kinds a manifest may declare under `contributes`. */
export const CONTRIBUTION_KINDS = Object.freeze([
  'panes', 'menus', 'actions', 'wizardPages', 'rollables', 'routes', 'settings', 'services',
]);

const SETTING_TYPES = ['boolean', 'string', 'number', 'choice', 'json'];
const REL_MODULE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+\.m?js$/;

const entryId = (kind, entry) => {
  if (typeof entry === 'string') return entry;
  if (!isPlainObject(entry)) return null;
  if (kind === 'rollables') return entry.path ?? entry.id ?? null;
  if (kind === 'routes') return entry.path ? `${String(entry.method || 'GET').toUpperCase()} ${entry.path}` : entry.id ?? null;
  if (kind === 'settings') return entry.key ?? entry.id ?? null;
  return entry.id ?? null;
};

function normaliseContributes(raw, errors, warnings) {
  const out = {};
  for (const kind of CONTRIBUTION_KINDS) out[kind] = [];
  if (raw === undefined) {
    errors.push('"contributes" is required (use {} when the plugin declares nothing)');
    return out;
  }
  if (!isPlainObject(raw)) {
    errors.push('"contributes" must be an object');
    return out;
  }
  for (const key of Object.keys(raw)) {
    if (!CONTRIBUTION_KINDS.includes(key)) warnings.push(`contributes.${key} is not a known contribution kind`);
  }
  for (const kind of CONTRIBUTION_KINDS) {
    let list = raw[kind];
    if (list === undefined) continue;
    if (kind === 'menus' && isPlainObject(list)) {
      // { nav: [...], app: [...], context: [...] } → flat [{ menu, id, ... }]
      const flat = [];
      for (const [menu, items] of Object.entries(list)) {
        if (!MENU_IDS.includes(menu)) {
          errors.push(`contributes.menus.${menu}: menu must be one of ${MENU_IDS.join(', ')}`);
          continue;
        }
        if (!Array.isArray(items)) {
          errors.push(`contributes.menus.${menu} must be an array`);
          continue;
        }
        for (const item of items) flat.push(typeof item === 'string' ? { menu, id: item } : { ...item, menu });
      }
      list = flat;
    }
    if (!Array.isArray(list)) {
      errors.push(`contributes.${kind} must be an array`);
      continue;
    }
    const seen = new Set();
    list.forEach((entry, i) => {
      const id = entryId(kind, entry);
      const at = `contributes.${kind}[${i}]`;
      if (typeof id !== 'string' || !id) {
        errors.push(`${at} needs ${kind === 'rollables' ? 'a "path"' : kind === 'routes' ? 'a "path"' : kind === 'settings' ? 'a "key"' : 'an "id"'}`);
        return;
      }
      if (kind !== 'routes' && !CONTRIBUTION_ID.test(id)) {
        errors.push(`${at}: "${id}" is not a valid id`);
        return;
      }
      const norm = typeof entry === 'string' ? { id } : { ...entry, id };
      if (kind === 'menus') {
        if (!MENU_IDS.includes(norm.menu)) {
          errors.push(`${at}: "menu" must be one of ${MENU_IDS.join(', ')}`);
          return;
        }
      }
      if (kind === 'settings') {
        norm.key = id;
        norm.type = norm.type || 'string';
        if (!SETTING_TYPES.includes(norm.type)) {
          errors.push(`${at}: setting type must be one of ${SETTING_TYPES.join(', ')}`);
          return;
        }
      }
      const uniq = kind === 'menus' ? `${norm.menu}:${id}` : id;
      if (seen.has(uniq)) {
        errors.push(`${at}: "${id}" is declared twice`);
        return;
      }
      seen.add(uniq);
      out[kind].push(norm);
    });
  }
  return out;
}

function normaliseDependencies(raw, field, errors, selfId) {
  const out = {};
  if (raw === undefined) return out;
  const pairs = Array.isArray(raw)
    ? raw.map((id) => [id, '*'])
    : isPlainObject(raw) ? Object.entries(raw) : null;
  if (!pairs) {
    errors.push(`"${field}" must be an array of plugin ids or an object of id → version range`);
    return out;
  }
  for (const [id, range] of pairs) {
    if (typeof id !== 'string' || !PLUGIN_ID.test(id)) errors.push(`${field}: "${id}" is not a valid plugin id`);
    else if (id === selfId) errors.push(`${field}: a plugin cannot depend on itself`);
    else if (!isValidRange(range)) errors.push(`${field}.${id}: "${range}" is not a supported version range`);
    else out[id] = String(range).trim() || '*';
  }
  return out;
}

/**
 * Validate and normalise a parsed plugin.json.
 * @param {unknown} raw
 * @param {{ expectedId?: string }} [opts] `expectedId` is the folder name; it must equal `id`.
 * @returns {{ ok: boolean, errors: string[], warnings: string[], manifest: object|null }}
 */
export function validateManifest(raw, { expectedId } = {}) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['plugin.json must contain a JSON object'], warnings, manifest: null };
  }

  const id = raw.id;
  if (typeof id !== 'string' || !PLUGIN_ID.test(id) || id.length > 64) {
    errors.push('"id" must be lower-case letters, digits and dashes, starting with a letter (max 64)');
  } else if (expectedId !== undefined && expectedId !== id) {
    errors.push(`"id" is "${id}" but the plugin folder is "${expectedId}"; they must match`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) errors.push('"name" must be a non-empty string');
  if (!parseVersion(raw.version)) errors.push('"version" must be a semantic version such as "1.0.0"');

  const str = (key) => {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') errors.push(`"${key}" must be a string`);
    return typeof raw[key] === 'string' ? raw[key] : undefined;
  };
  const bool = (key, dflt) => {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') errors.push(`"${key}" must be true or false`);
    return typeof raw[key] === 'boolean' ? raw[key] : dflt;
  };

  const main = raw.main === undefined ? 'index.mjs' : raw.main;
  if (typeof main !== 'string' || !REL_MODULE.test(main)) {
    errors.push('"main" must be a relative .mjs/.js path inside the plugin folder');
  }
  let server = raw.server;
  if (server === true) server = 'server.mjs';
  if (server !== undefined && server !== false && (typeof server !== 'string' || !REL_MODULE.test(server))) {
    errors.push('"server" must be true, false or a relative .mjs/.js path inside the plugin folder');
  }

  const engines = {};
  if (raw.engines !== undefined) {
    if (!isPlainObject(raw.engines)) errors.push('"engines" must be an object');
    else if (raw.engines.builder !== undefined) {
      if (!isValidRange(raw.engines.builder)) errors.push('"engines.builder" is not a supported version range');
      else engines.builder = raw.engines.builder;
    }
  }
  if (raw.order !== undefined && !Number.isFinite(raw.order)) errors.push('"order" must be a number');

  const selfId = typeof id === 'string' ? id : undefined;
  const dependencies = normaliseDependencies(raw.dependencies, 'dependencies', errors, selfId);
  const optionalDependencies = normaliseDependencies(raw.optionalDependencies, 'optionalDependencies', errors, selfId);
  for (const dep of Object.keys(optionalDependencies)) {
    if (dep in dependencies) errors.push(`"${dep}" is listed in both dependencies and optionalDependencies`);
  }
  const contributes = normaliseContributes(raw.contributes, errors, warnings);

  const manifest = {
    id,
    name: typeof raw.name === 'string' ? raw.name.trim() : raw.name,
    version: raw.version,
    description: str('description') || '',
    author: str('author') || '',
    icon: str('icon') || '',
    main,
    server: server === false ? undefined : server,
    dependencies,
    optionalDependencies,
    enabledByDefault: bool('enabledByDefault', true),
    required: bool('required', false),
    engines,
    order: Number.isFinite(raw.order) ? raw.order : 100,
    contributes,
  };
  return { ok: errors.length === 0, errors, warnings, manifest: errors.length === 0 ? manifest : null };
}
