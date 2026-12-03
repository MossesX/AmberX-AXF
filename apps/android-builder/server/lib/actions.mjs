// Server-side action registry. An action is a named operation with declared
// params; GET /api/actions lists them and POST /api/actions/:id runs one, which
// is how the CLI, MCP and voice drive everything the UI can do.

import { isPlainObject } from './http.mjs';

export const ACTION_ID = /^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)*$/;
export const PARAM_TYPES = Object.freeze(['string', 'number', 'integer', 'boolean', 'object', 'array', 'any']);
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class ActionError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
    Object.assign(this, extra);
  }
}
const fail = (code, message, extra) => {
  throw new ActionError(code, message, extra);
};

/** Accepts `[{ name, type, ... }]` or `{ name: { type, ... } }` (or `{ name: 'type' }`). */
function normalizeParams(id, params) {
  if (params === undefined || params === null) return [];
  const list = Array.isArray(params)
    ? params
    : isPlainObject(params)
      ? Object.entries(params).map(([name, spec]) => (typeof spec === 'string' ? { name, type: spec } : { ...spec, name }))
      : fail('invalid_contribution', `Action "${id}": params must be an array or an object`);
  const seen = new Set();
  return Object.freeze(list.map((p) => {
    if (!isPlainObject(p) || typeof p.name !== 'string' || !PARAM_NAME.test(p.name)) fail('invalid_contribution', `Action "${id}": every param needs a valid name`);
    if (seen.has(p.name)) fail('invalid_contribution', `Action "${id}": param "${p.name}" is declared twice`);
    seen.add(p.name);
    const type = p.type ?? 'string';
    if (!PARAM_TYPES.includes(type)) fail('invalid_contribution', `Action "${id}": param "${p.name}" has unknown type "${type}"`);
    if (p.enum !== undefined && !(Array.isArray(p.enum) && p.enum.length > 0)) fail('invalid_contribution', `Action "${id}": param "${p.name}" enum must be a non-empty array`);
    return Object.freeze({
      name: p.name,
      type,
      required: p.required === true,
      enum: p.enum ? Object.freeze([...p.enum]) : undefined,
      default: p.default,
      description: p.description ?? '',
    });
  }));
}

// Values often arrive as text (CLI `--param k=v`, voice slots): convert when it is unambiguous.
function coerce(spec, value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if ((spec.type === 'number' || spec.type === 'integer') && text !== '' && Number.isFinite(Number(text))) return Number(text);
  if (spec.type === 'boolean' && /^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if ((spec.type === 'object' && text.startsWith('{')) || (spec.type === 'array' && text.startsWith('['))) {
    try {
      return JSON.parse(text);
    } catch {
      return value;
    }
  }
  return value;
}

const typeOk = (type, v) =>
  type === 'any'
  || (type === 'string' && typeof v === 'string')
  || (type === 'number' && typeof v === 'number' && Number.isFinite(v))
  || (type === 'integer' && Number.isInteger(v))
  || (type === 'boolean' && typeof v === 'boolean')
  || (type === 'object' && isPlainObject(v))
  || (type === 'array' && Array.isArray(v));

/** Validate raw params against an action's declaration; returns the cleaned params. */
export function resolveParams(action, raw) {
  if (!(raw === undefined || raw === null || isPlainObject(raw))) fail('invalid_params', `Action "${action.id}": params must be an object`);
  const input = raw || {};
  const known = new Set(action.params.map((p) => p.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) fail('invalid_params', `Action "${action.id}" has no param "${key}"`, { param: key });
  }
  const out = {};
  for (const spec of action.params) {
    let value = input[spec.name];
    if (value === undefined || value === null || value === '') {
      if (spec.default !== undefined) out[spec.name] = structuredClone(spec.default);
      else if (spec.required) fail('invalid_params', `Action "${action.id}" needs param "${spec.name}"`, { param: spec.name });
      continue;
    }
    value = coerce(spec, value);
    if (!typeOk(spec.type, value)) fail('invalid_params', `Action "${action.id}": param "${spec.name}" must be ${spec.type === 'any' ? 'set' : `a ${spec.type}`.replace('a object', 'an object').replace('a array', 'an array').replace('a integer', 'an integer')}`, { param: spec.name });
    if (spec.enum && !spec.enum.includes(value)) fail('invalid_params', `Action "${action.id}": param "${spec.name}" must be one of ${spec.enum.join(', ')}`, { param: spec.name });
    out[spec.name] = value;
  }
  return out;
}

export function createActions({ onChange } = {}) {
  const actions = new Map();
  let seq = 0;

  const describe = (a) => ({
    id: a.id,
    title: a.title,
    description: a.description,
    category: a.category,
    params: a.params.map((p) => ({ ...p })),
    voice: [...a.voice],
    destructive: a.destructive,
    plugin: a.plugin,
  });

  const api = {
    /** Register an action for `owner` ('core' or a plugin id). Returns a dispose function. */
    add(owner, id, def) {
      if (typeof id !== 'string' || !ACTION_ID.test(id) || id.length > 96) fail('invalid_contribution', `Action id "${id}" is not valid`);
      if (!isPlainObject(def)) fail('invalid_contribution', `Action "${id}" needs a definition object`);
      if (typeof def.run !== 'function') fail('invalid_contribution', `Action "${id}" needs a run(params, ctx) function`);
      if (actions.has(id)) fail('duplicate_contribution', `Action "${id}" is already registered by "${actions.get(id).plugin}"`);
      const voice = def.voice === undefined ? [] : def.voice;
      if (!Array.isArray(voice) || voice.some((v) => typeof v !== 'string')) fail('invalid_contribution', `Action "${id}": voice must be an array of phrases`);
      const action = Object.freeze({
        id,
        title: typeof def.title === 'string' && def.title ? def.title : id,
        description: typeof def.description === 'string' ? def.description : '',
        category: typeof def.category === 'string' ? def.category : id.split(/[._-]/)[0],
        params: normalizeParams(id, def.params),
        voice: Object.freeze([...voice]),
        destructive: def.destructive === true,
        run: def.run,
        plugin: owner,
        seq: seq++,
      });
      actions.set(id, action);
      onChange?.({ type: 'add', id, plugin: owner });
      return () => {
        if (actions.get(id) !== action) return;
        actions.delete(id);
        onChange?.({ type: 'remove', id, plugin: owner });
      };
    },
    has: (id) => actions.has(id),
    get: (id) => actions.get(id),
    list: () => [...actions.values()].sort((a, b) => a.seq - b.seq),
    /** JSON-safe description of one action, or of all of them. */
    describe: (id) => (id === undefined ? api.list().map(describe) : actions.has(id) ? describe(actions.get(id)) : undefined),
    /** Validate params and run. Rejects with ActionError('unknown_action' | 'invalid_params') or whatever run() throws. */
    async run(id, params, ctx = {}) {
      const action = actions.get(id);
      if (!action) fail('unknown_action', `There is no action "${id}"`);
      const resolved = resolveParams(action, params);
      return action.run(resolved, { ...ctx, action: describe(action) });
    },
  };
  return api;
}
