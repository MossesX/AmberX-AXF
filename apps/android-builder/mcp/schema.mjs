// Action declarations → MCP tool definitions. Nothing here knows any
// particular action: the tool list is whatever the registry says it is.

import { createHash } from 'node:crypto';

export const TOOL_NAME_MAX = 64;
const TOOL_NAME_OK = /^[a-zA-Z0-9_-]+$/;

const TYPE_SCHEMA = Object.freeze({
  string: { type: 'string' },
  number: { type: 'number' },
  integer: { type: 'integer' },
  boolean: { type: 'boolean' },
  object: { type: 'object' },
  array: { type: 'array' },
  any: {},
});

/** JSON Schema for one declared param. */
export function paramSchema(spec) {
  const schema = { ...(TYPE_SCHEMA[spec.type] ?? {}) };
  if (spec.description) schema.description = spec.description;
  if (spec.enum) schema.enum = [...spec.enum];
  if (spec.default !== undefined) schema.default = spec.default;
  return schema;
}

/**
 * JSON Schema for an action's params. Actions that do not declare `projectId`
 * still run against a project (the server passes it as context), so the schema
 * offers it as an optional property unless `contextProject` is false.
 */
export function actionInputSchema(action, { contextProject = true } = {}) {
  const properties = {};
  const required = [];
  for (const spec of action.params) {
    properties[spec.name] = paramSchema(spec);
    if (spec.required) required.push(spec.name);
  }
  if (contextProject && !Object.hasOwn(properties, 'projectId')) {
    properties.projectId = { type: 'string', description: 'Project this action works on. Defaults to the project the MCP server was started with, if any.' };
  }
  const schema = { type: 'object', properties, additionalProperties: false };
  if (required.length) schema.required = required;
  return schema;
}

/**
 * Tool names must match [a-zA-Z0-9_-]{1,64}; action ids use dots. Dots become
 * underscores, and a name that would collide or run long gets a short hash of
 * the id so the mapping stays one-to-one and stable.
 */
export function toolNames(ids) {
  const byId = new Map();
  const taken = new Map();
  const hashed = (id, base) => `${base.slice(0, TOOL_NAME_MAX - 9)}_${createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
  const plain = (id) => id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const counts = new Map();
  for (const id of ids) counts.set(plain(id), (counts.get(plain(id)) ?? 0) + 1);
  for (const id of ids) {
    const base = plain(id);
    let name = base;
    // An id that is already a valid tool name keeps it; the others that map onto it step aside.
    const clash = counts.get(base) > 1 && !(TOOL_NAME_OK.test(id) && id === base);
    if (base.length > TOOL_NAME_MAX || clash || base === '') name = hashed(id, base);
    while (taken.has(name)) name = hashed(`${id}#${name}`, base);
    taken.set(name, id);
    byId.set(id, name);
  }
  return byId;
}

/** One MCP tool for one action. */
export function actionToTool(action, name, options) {
  const lines = [action.description || action.title];
  if (action.voice.length) lines.push(`Also said as: ${action.voice.slice(0, 3).map((v) => `"${v}"`).join(', ')}.`);
  if (action.destructive) lines.push('Destructive: confirm with the user before running.');
  return {
    name,
    title: action.title,
    description: lines.join(' '),
    inputSchema: actionInputSchema(action, options),
    annotations: { title: action.title, destructiveHint: action.destructive, openWorldHint: false },
    _meta: { 'android-builder/action': action.id, 'android-builder/category': action.category, 'android-builder/plugin': action.plugin },
  };
}
