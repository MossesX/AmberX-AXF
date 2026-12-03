// Validation for project documents: the JSON Schema in schema.mjs (structure), then the rules a schema
// cannot express (unique ids, references between parts, setting ranges, safe override paths).
// No dependencies: validateSchema implements exactly the keywords in SUPPORTED_KEYWORDS.

import {
  projectDocSchema, SUPPORTED_KEYWORDS, ACTION_TYPES_WITH_TARGET, ALL_SCREENS,
} from './schema.mjs';
import { isPartPath } from './parts.mjs';

const typeOf = (v) => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isFinite(v) ? 'number' : 'invalid-number';
  return typeof v;
};
const matchesType = (v, type) => {
  const actual = typeOf(v);
  if (type === 'integer') return actual === 'number' && Number.isInteger(v);
  return actual === type;
};
const isPlainObject = (v) => typeOf(v) === 'object';
const at = (path, key) => (typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key);
const show = (v) => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

const patternCache = new Map();
const regex = (source) => {
  if (!patternCache.has(source)) patternCache.set(source, new RegExp(source, 'u'));
  return patternCache.get(source);
};

function resolveRef(root, pointer) {
  if (!pointer.startsWith('#/')) throw new Error(`Unsupported $ref "${pointer}": only local references are supported`);
  let cur = root;
  for (const key of pointer.slice(2).split('/')) cur = cur?.[key];
  if (!cur) throw new Error(`Unresolved $ref "${pointer}"`);
  return cur;
}

// When every branch of a oneOf is an object with a `type` const, the value's own `type` picks the branch,
// so errors name the real problem instead of "matches none of 5 shapes".
function discriminated(root, branches, value) {
  if (!isPlainObject(value)) return null;
  const resolved = branches.map((b) => (b.$ref ? resolveRef(root, b.$ref) : b));
  const tags = resolved.map((b) => b.properties?.type?.const);
  if (tags.some((t) => t === undefined)) return null;
  const index = tags.indexOf(value.type);
  return { branch: index === -1 ? null : resolved[index], tags };
}

function check(root, schema, value, path, errors) {
  if (schema.$ref) { check(root, resolveRef(root, schema.$ref), value, path, errors); return; }
  const fail = (keyword, message) => errors.push({ path, keyword, message });

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      fail('type', `must be ${types.join(' or ')}, got ${typeOf(value)}`);
      return;
    }
  }
  if (schema.const !== undefined && value !== schema.const) fail('const', `must be ${show(schema.const)}, got ${show(value)}`);
  if (schema.enum && !schema.enum.includes(value)) {
    fail('enum', `must be one of ${schema.enum.map(show).join(', ')}; got ${show(value)}`);
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      fail('minLength', schema.minLength === 1 ? 'must not be empty' : `must be at least ${schema.minLength} characters`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail('maxLength', `must be at most ${schema.maxLength} characters`);
    if (schema.pattern && !regex(schema.pattern).test(value)) fail('pattern', `${show(value)} does not match ${schema.pattern}`);
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail('minimum', `must be at least ${schema.minimum}, got ${value}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail('maximum', `must be at most ${schema.maximum}, got ${value}`);
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail('minItems', `must have at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail('maxItems', `must have at most ${schema.maxItems} items, got ${value.length}`);
    if (schema.items) value.forEach((item, i) => check(root, schema.items, item, at(path, i), errors));
  }

  if (isPlainObject(value)) {
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: at(path, key), keyword: 'required', message: 'is required' });
    }
    for (const [key, child] of Object.entries(value)) {
      if (schema.propertyNames) {
        const before = errors.length;
        check(root, { type: 'string', ...schema.propertyNames }, key, at(path, key), errors);
        for (const e of errors.slice(before)) { e.keyword = 'propertyNames'; e.message = `key ${e.message}`; }
      }
      if (Object.hasOwn(props, key)) check(root, props[key], child, at(path, key), errors);
      else if (schema.additionalProperties === false) errors.push({ path: at(path, key), keyword: 'additionalProperties', message: 'is not a known property' });
      else if (isPlainObject(schema.additionalProperties)) check(root, schema.additionalProperties, child, at(path, key), errors);
    }
  }

  if (schema.oneOf) {
    const picked = discriminated(root, schema.oneOf, value);
    if (picked) {
      if (picked.branch) check(root, picked.branch, value, path, errors);
      else errors.push({ path: at(path, 'type'), keyword: 'oneOf', message: `must be one of ${picked.tags.map(show).join(', ')}; got ${show(value.type)}` });
    } else {
      const passing = schema.oneOf.filter((branch) => {
        const scratch = [];
        check(root, branch, value, path, scratch);
        return scratch.length === 0;
      }).length;
      if (passing !== 1) fail('oneOf', `must match exactly one of ${schema.oneOf.length} shapes, matched ${passing}`);
    }
  }
}

/** Keywords used anywhere in `schema` that validateSchema does not implement. Empty for a portable schema. */
export function unsupportedKeywords(schema) {
  const found = new Set();
  const walk = (node) => {
    if (!isPlainObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (!SUPPORTED_KEYWORDS.includes(key)) found.add(key);
      if (key === 'properties' || key === '$defs') Object.values(value).forEach(walk);
      else if (key === 'oneOf') value.forEach(walk);
      else if (key === 'items' || key === 'additionalProperties' || key === 'propertyNames') walk(value);
    }
  };
  walk(schema);
  return [...found];
}

/** Validate `value` against a JSON Schema (the subset in SUPPORTED_KEYWORDS). Returns a list of errors. */
export function validateSchema(schema, value) {
  const errors = [];
  check(schema, schema, value, '', errors);
  return errors;
}

const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue',
  'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if',
  'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private',
  'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this',
  'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null',
]);

// Rules that hold between parts. Runs only on a structurally valid document.
function checkSemantics(doc, errors, warnings) {
  const err = (path, message) => errors.push({ path, keyword: 'semantic', message });
  const warn = (path, message) => warnings.push({ path, keyword: 'semantic', message });

  const unique = (items, path, what, seen = new Set()) => {
    items.forEach((item, i) => {
      if (seen.has(item.id)) err(`${path}[${i}].id`, `duplicate ${what} id ${show(item.id)}`);
      seen.add(item.id);
    });
    return seen;
  };

  for (const segment of doc.packageName.split('.')) {
    if (JAVA_KEYWORDS.has(segment)) err('packageName', `segment ${show(segment)} is a reserved Java keyword`);
  }
  if (doc.packageName.startsWith('com.example.')) {
    warn('packageName', 'com.example.* cannot be published to Google Play; change it before release');
  }

  const screenIds = unique(doc.screens, 'screens', 'screen');
  const regionsOf = new Map(doc.screens.map((s) => [s.id, new Set(s.regions)]));
  doc.screens.forEach((screen, i) => {
    if (regionsOf.get(screen.id).size !== screen.regions.length) err(`screens[${i}].regions`, 'regions must be unique');
  });
  const featureIds = unique(doc.features, 'features', 'feature');
  const sourceIds = unique(doc.data.sources, 'data.sources', 'data source');

  const checkAction = (action, path) => {
    if (ACTION_TYPES_WITH_TARGET.includes(action.type) && !action.target) {
      err(`${path}.target`, `is required for a ${show(action.type)} action`);
    }
    if (action.type === 'navigate' && action.target && !screenIds.has(action.target)) {
      err(`${path}.target`, `screen ${show(action.target)} does not exist`);
    }
    if (action.type === 'open-settings' && !doc.screens.some((s) => s.kind === 'settings')) {
      warn(path, 'opens Settings, but the project has no screen of kind "settings"');
    }
  };
  const checkMenuItems = (items, path) => {
    unique(items, path, 'item');
    items.forEach((item, i) => checkAction(item.action, `${path}[${i}].action`));
  };

  checkMenuItems(doc.shell.appMenu.items, 'shell.appMenu.items');

  const { nav } = doc.shell;
  unique(nav.items, 'shell.nav.items', 'navigation item');
  nav.items.forEach((item, i) => {
    if (!screenIds.has(item.screen)) err(`shell.nav.items[${i}].screen`, `screen ${show(item.screen)} does not exist`);
  });
  if (nav.kind !== 'none' && nav.items.length === 0) warn('shell.nav.items', `navigation kind ${show(nav.kind)} has no items`);
  if (nav.kind === 'bottom' && nav.items.length > 5) warn('shell.nav.items', 'a bottom bar shows at most 5 items; the rest are left out');

  unique(doc.shell.toolbars, 'shell.toolbars', 'toolbar');
  doc.shell.toolbars.forEach((toolbar, i) => {
    const path = `shell.toolbars[${i}]`;
    if (toolbar.screen !== ALL_SCREENS && !screenIds.has(toolbar.screen)) err(`${path}.screen`, `screen ${show(toolbar.screen)} does not exist`);
    checkMenuItems(toolbar.items, `${path}.items`);
  });

  unique(doc.shell.dataViews, 'shell.dataViews', 'data view');
  doc.shell.dataViews.forEach((view, i) => {
    const path = `shell.dataViews[${i}]`;
    if (!screenIds.has(view.screen)) err(`${path}.screen`, `screen ${show(view.screen)} does not exist`);
    else if (!regionsOf.get(view.screen).has(view.region)) err(`${path}.region`, `screen ${show(view.screen)} has no region ${show(view.region)}`);
    if (!sourceIds.has(view.source)) err(`${path}.source`, `data source ${show(view.source)} does not exist`);
  });

  unique(doc.shell.settings.sections, 'shell.settings.sections', 'settings section');
  const settingIds = new Set();
  doc.shell.settings.sections.forEach((section, s) => {
    const base = `shell.settings.sections[${s}].items`;
    // Setting ids are storage keys in the generated app, so they are unique across all sections.
    unique(section.items, base, 'setting', settingIds);
    section.items.forEach((item, i) => {
      const path = `${base}[${i}]`;
      if (item.type === 'choice') {
        const values = item.options.map((o) => o.value);
        if (new Set(values).size !== values.length) err(`${path}.options`, 'option values must be unique');
        if (!values.includes(item.default)) err(`${path}.default`, `${show(item.default)} is not one of the options`);
      } else if (item.type === 'slider') {
        if (item.min >= item.max) err(`${path}.max`, `must be greater than min (${item.min})`);
        else if (item.default < item.min || item.default > item.max) err(`${path}.default`, `must be between ${item.min} and ${item.max}`);
      } else if (item.type === 'text') {
        if (item.maxLength !== undefined && item.default.length > item.maxLength) err(`${path}.default`, `is longer than maxLength (${item.maxLength})`);
      } else if (item.type === 'link') {
        checkAction(item.action, `${path}.action`);
      }
    });
  });

  doc.data.sources.forEach((source, i) => {
    const path = `data.sources[${i}]`;
    const names = source.fields.map((f) => f.name);
    if (new Set(names).size !== names.length) err(`${path}.fields`, 'field names must be unique');
    if (source.kind === 'feature') {
      if (!source.featureId) err(`${path}.featureId`, 'is required for a "feature" data source');
      else if (!featureIds.has(source.featureId)) err(`${path}.featureId`, `feature ${show(source.featureId)} is not in the project`);
    }
    if (source.kind === 'remote' && !source.url) err(`${path}.url`, 'is required for a "remote" data source');
  });

  for (const file of Object.keys(doc.overrides.files)) {
    if (file.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) {
      err(at('overrides.files', file), 'must be a normalized relative path inside the project');
    }
  }

  const checkPartPath = (value, path) => {
    if (!isPartPath(value)) err(path, `${show(value)} is not a known part`);
  };
  doc.locks.forEach((lock, i) => checkPartPath(lock, `locks[${i}]`));
  if (new Set(doc.locks).size !== doc.locks.length) err('locks', 'locks must be unique');

  unique(doc.rollHistory, 'rollHistory', 'roll');
  doc.rollHistory.forEach((roll, i) => {
    roll.parts.forEach((p, j) => checkPartPath(p, `rollHistory[${i}].parts[${j}]`));
    for (const side of ['before', 'after']) {
      for (const key of Object.keys(roll[side])) checkPartPath(key, `rollHistory[${i}].${side}.${key}`);
    }
  });

  unique(doc.snapshots, 'snapshots', 'snapshot');
  doc.snapshots.forEach((snapshot, i) => {
    const path = `snapshots[${i}].doc`;
    // A snapshot holds a full document of the same version, minus its own snapshots (no nesting).
    const inner = validateProjectDoc(snapshot.doc);
    for (const e of inner.errors) errors.push({ ...e, path: e.path ? `${path}.${e.path}` : path });
    if (inner.ok && snapshot.doc.snapshots.length > 0) err(`${path}.snapshots`, 'a snapshot must not contain snapshots');
  });

  const sum = (key) => doc.aiUsage.events.reduce((n, e) => n + e[key], 0);
  const { totals, events } = doc.aiUsage;
  // Events may be trimmed to the newest LIMITS.aiUsageEvents; totals are lifetime, so they never run behind.
  if (totals.requests < events.length || totals.inputTokens < sum('inputTokens') || totals.outputTokens < sum('outputTokens')) {
    err('aiUsage.totals', 'totals are lower than the recorded events');
  }
}

/**
 * Validate a project document.
 * @returns {{ ok: boolean, errors: Issue[], warnings: Issue[] }} where Issue is { path, keyword, message }.
 * `errors` make the document invalid; `warnings` are advice the builder shows but never blocks on.
 */
export function validateProjectDoc(doc) {
  const errors = validateSchema(projectDocSchema, doc);
  const warnings = [];
  if (errors.length === 0) checkSemantics(doc, errors, warnings);
  return { ok: errors.length === 0, errors, warnings };
}

export class ProjectDocError extends Error {
  constructor(errors) {
    const lines = errors.slice(0, 8).map((e) => `  ${e.path || '(document)'}: ${e.message}`);
    if (errors.length > 8) lines.push(`  ...and ${errors.length - 8} more`);
    super(`Invalid project document:\n${lines.join('\n')}`);
    this.name = 'ProjectDocError';
    this.errors = errors;
  }
}

/** Return `doc` if it is valid; throw ProjectDocError (with `.errors`) if it is not. */
export function assertProjectDoc(doc) {
  const result = validateProjectDoc(doc);
  if (!result.ok) throw new ProjectDocError(result.errors);
  return doc;
}

export const isValidProjectDoc = (doc) => validateProjectDoc(doc).ok;
