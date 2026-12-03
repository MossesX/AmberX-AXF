// Command-line parsing for axf-android: options, and turning `k=v` text into
// typed action params using the action's own declaration.

import { readFileSync } from 'node:fs';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.code = 'usage';
  }
}

/** Options the CLI itself understands. Anything else long-form is kept in `extra` (action params for `run`). */
export const OPTIONS = Object.freeze({
  url: { type: 'value', short: 'u' },
  token: { type: 'value' },
  json: { type: 'flag', short: 'j' },
  compact: { type: 'flag' },
  project: { type: 'value', short: 'P' },
  param: { type: 'list', short: 'p' },
  params: { type: 'value' },
  action: { type: 'value' },
  category: { type: 'value', short: 'c' },
  plugin: { type: 'value' },
  search: { type: 'value', short: 's' },
  name: { type: 'value', short: 'n' },
  boilerplate: { type: 'value', short: 'b' },
  template: { type: 'value', short: 't' },
  package: { type: 'value' },
  'theme-mode': { type: 'value' },
  feature: { type: 'list', short: 'f' },
  doc: { type: 'value' },
  rev: { type: 'value' },
  timeout: { type: 'value' },
  yes: { type: 'flag', short: 'y' },
  'no-save': { type: 'flag' },
  help: { type: 'flag', short: 'h' },
  version: { type: 'flag', short: 'V' },
});

const SHORT = Object.fromEntries(Object.entries(OPTIONS).filter(([, o]) => o.short).map(([name, o]) => [o.short, name]));

/**
 * Split argv into positionals, known options and unknown `--key[=value]` extras.
 * `passthrough` lists option names that should be treated as extras even though
 * the CLI knows them (so `run projects.create --name X` reaches the action).
 */
export function parseArgv(argv, { passthrough = [] } = {}) {
  const positionals = [];
  const options = {};
  const extra = [];
  const set = (name, value) => {
    const spec = OPTIONS[name];
    if (spec.type === 'list') (options[name] ||= []).push(value);
    else options[name] = value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      const spec = passthrough.includes(name) ? undefined : OPTIONS[name];
      if (!spec) {
        // Unknown: `--key=value`, `--key value`, or a bare `--key` meaning true.
        const next = argv[i + 1];
        if (inline !== undefined) extra.push([name, inline]);
        else if (next !== undefined && !(next.startsWith('-') && next.length > 1 && !/^-\d/.test(next))) {
          extra.push([name, next]);
          i += 1;
        } else extra.push([name, true]);
        continue;
      }
      if (spec.type === 'flag') {
        if (inline !== undefined && !/^(true|false)$/i.test(inline)) throw new UsageError(`--${name} does not take a value`);
        set(name, inline === undefined ? true : inline.toLowerCase() === 'true');
        continue;
      }
      const value = inline ?? argv[(i += 1)];
      if (value === undefined) throw new UsageError(`--${name} needs a value`);
      set(name, value);
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1 && !/^-\d/.test(arg)) {
      const letters = arg.slice(1);
      for (let k = 0; k < letters.length; k += 1) {
        const name = SHORT[letters[k]];
        if (!name) throw new UsageError(`Unknown option -${letters[k]}`);
        const spec = OPTIONS[name];
        if (spec.type === 'flag') {
          set(name, true);
          continue;
        }
        const rest = letters.slice(k + 1);
        const value = rest !== '' ? rest : argv[(i += 1)];
        if (value === undefined) throw new UsageError(`-${letters[k]} needs a value`);
        set(name, value);
        break;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, options, extra };
}

const defaultReadFile = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    throw new UsageError(`Cannot read ${path}: ${e.code || e.message}`);
  }
};

const parseJson = (text, what) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${what} is not valid JSON`);
  }
};

const article = (type) => (/^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`);

/** Convert one text value to the declared type. Text that cannot be converted is a usage error naming the param. */
export function coerceValue(spec, text) {
  if (typeof text !== 'string') return text;
  const type = spec?.type ?? 'any-text';
  const trimmed = text.trim();
  const bad = () => new UsageError(`Param "${spec.name}" must be ${article(type)}, got "${text}"`);
  switch (type) {
    case 'string':
      return text;
    case 'number':
    case 'integer': {
      const n = Number(trimmed);
      if (trimmed === '' || !Number.isFinite(n) || (type === 'integer' && !Number.isInteger(n))) throw bad();
      return n;
    }
    case 'boolean':
      if (/^(true|yes|on|1)$/i.test(trimmed)) return true;
      if (/^(false|no|off|0)$/i.test(trimmed)) return false;
      throw bad();
    case 'object': {
      const v = parseJson(trimmed, `Param "${spec.name}"`);
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad();
      return v;
    }
    case 'array': {
      if (trimmed.startsWith('[')) {
        const v = parseJson(trimmed, `Param "${spec.name}"`);
        if (!Array.isArray(v)) throw bad();
        return v;
      }
      // `tags=a,b,c` is the friendly spelling of a list of text.
      return trimmed === '' ? [] : trimmed.split(',').map((s) => s.trim());
    }
    default: {
      // `any`, or a param the action does not declare: JSON when it parses, text otherwise.
      if (trimmed === '') return text;
      try {
        return JSON.parse(trimmed);
      } catch {
        return text;
      }
    }
  }
}

function setPath(target, path, value, label) {
  let node = target;
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i];
    if (node[key] === undefined) node[key] = {};
    else if (node[key] === null || typeof node[key] !== 'object' || Array.isArray(node[key])) throw new UsageError(`Param "${label}" conflicts with an earlier value for "${path.slice(0, i + 1).join('.')}"`);
    node = node[key];
  }
  node[path.at(-1)] = value;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Build the params object for an action.
 *
 *   k=v          text converted to the declared type of `k`
 *   k:=<json>    raw JSON, no conversion
 *   k=@file      value read from a file (k:=@file for a JSON file); `@-` is stdin
 *   a.b.c=v      nested: sets { a: { b: { c: v } } } (for object params such as a patch)
 *
 * @param {object} input
 * @param {string[]} [input.pairs] `--param` values
 * @param {string} [input.json] `--params`: a JSON object, `@file` or `-` for stdin
 * @param {Array<[string, string|true]>} [input.extra] `--key value` shorthands
 * @param {Array<{name:string,type:string}>} [input.specs] the action's declared params
 * @param {(path: string) => string} [input.readFile]
 * @param {() => string} [input.readStdin]
 */
export function buildParams({ pairs = [], json, extra = [], specs = [], readFile = defaultReadFile, readStdin } = {}) {
  const byName = new Map(specs.map((s) => [s.name, s]));
  const stdin = () => {
    if (!readStdin) throw new UsageError('Nothing to read on standard input');
    return readStdin();
  };
  const source = (ref) => (ref === '-' ? stdin() : readFile(ref));
  const out = {};

  if (json !== undefined) {
    const text = json === '-' ? stdin() : json.startsWith('@') ? source(json.slice(1)) : json;
    const base = parseJson(text, '--params');
    if (base === null || typeof base !== 'object' || Array.isArray(base)) throw new UsageError('--params must be a JSON object');
    Object.assign(out, base);
  }

  const assign = (key, raw, { rawJson }) => {
    const path = key.split('.');
    if (path.some((part) => part === '' || FORBIDDEN_KEYS.has(part))) throw new UsageError(`"${key}" is not a valid param name`);
    let value = raw;
    if (typeof value === 'string' && value.startsWith('@') && value.length > 1) value = source(value.slice(1));
    if (rawJson) value = parseJson(String(value), `Param "${key}"`);
    else if (path.length === 1) value = coerceValue(byName.get(key) ?? { name: key, type: 'any' }, value);
    else value = coerceValue({ name: key, type: 'any' }, value);
    setPath(out, path, value, key);
  };

  for (const pair of pairs) {
    const m = /^([^=:]+?)(:=|=)([\s\S]*)$/.exec(pair);
    if (!m) throw new UsageError(`--param takes key=value, got "${pair}"`);
    assign(m[1].trim(), m[3], { rawJson: m[2] === ':=' });
  }
  for (const [flag, value] of extra) {
    // `--theme-mode x` reaches a param declared as themeMode.
    const camel = flag.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
    const key = byName.has(flag) || flag.includes('.') ? flag : camel;
    if (specs.length && !byName.has(key.split('.')[0])) throw new UsageError(`Unknown option --${flag}. This action takes: ${specs.map((s) => s.name).join(', ') || 'no params'}`);
    assign(key, value, { rawJson: false });
  }
  return out;
}
