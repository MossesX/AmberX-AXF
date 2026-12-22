/**
 * amberx-db@1: where the AmberX shell, its apps and its plugins keep everything: Postgres on axHub, and nowhere else.
 *
 * Three tables (`amberx-db-schema.sql`, the same text as `schemaSql()` here), every row under its owner (the shell is
 * `plugins/amberx-shell`, an app or plugin is `plugins/<its id>`):
 *
 *   amberx_settings   one row per setting: owner, key, value
 *   amberx_rows       one row per item of a plugin's or app's data table: owner, tbl, id, data
 *   amberx_docs       one row per single saved thing that is not a table (the desktop arrangement): owner, name, data
 *
 * Nothing here opens a connection, reads a credential or touches a disk. The host (axHub's side) hands in `sql`, a
 * thing with `query(text, params)` the way a Postgres pool or client has it; the connection and its credentials stay
 * on axHub. Every statement this file ever sends is in `AMBERX_SQL` or `AMBERX_DB_SCHEMA`, with values only as
 * parameters, so a host can let exactly these through and nothing else.
 *
 * `db.store(owner)` is the same data by path, the way the shell and the plugin loader ask for it: `settings.json` is
 * the owner's settings rows, `tables/<table>/<row>.json` is a row, any other path is a doc. Those names are only
 * addresses: no file of that name is ever written.
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const DB_FRAME = 'amberx-db@1';
export const DB_SCHEMA_FILE = 'amberx-db-schema.sql';
export const DB_SCHEMA_VERSION = 1;
export const DB_TABLES = Object.freeze({ schema: 'amberx_schema', settings: 'amberx_settings', rows: 'amberx_rows', docs: 'amberx_docs' } as const);
/** The path that means "this owner's settings" in `db.store(owner)` (the plugin contract's PLUGIN_SETTINGS_DOC). */
export const DB_SETTINGS_PATH = 'settings.json';
/** `tables/<table>/<row>.json` means a row in `db.store(owner)` (the plugin contract's PLUGIN_TABLES_DIR). */
export const DB_TABLES_DIR = 'tables';
export const DB_CODES = Object.freeze(['not_available', 'invalid', 'failed'] as const);
export type DbCode = (typeof DB_CODES)[number];

/** The tables, in the order they are made. Every statement may run again and changes nothing the second time. */
export const AMBERX_DB_SCHEMA: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${DB_TABLES.schema} (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS ${DB_TABLES.settings} (
  owner TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, key)
)`,
  `CREATE TABLE IF NOT EXISTS ${DB_TABLES.rows} (
  owner TEXT NOT NULL,
  tbl TEXT NOT NULL,
  id TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, tbl, id)
)`,
  `CREATE TABLE IF NOT EXISTS ${DB_TABLES.docs} (
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, name)
)`,
  `INSERT INTO ${DB_TABLES.schema} (version) VALUES (${DB_SCHEMA_VERSION}) ON CONFLICT (version) DO NOTHING`,
]);

/** The text of `amberx-db-schema.sql`. The test fails when the file and this differ. */
export function schemaSql(): string {
  return [
    `-- ${DB_FRAME}: the tables the AmberX shell, its apps and its plugins keep everything in (Postgres on axHub).`,
    '-- Generated from AMBERX_DB_SCHEMA in amberx-db.ts; change it there. Safe to run again.',
    '',
    ...AMBERX_DB_SCHEMA.map((s) => `${s};\n`),
  ].join('\n');
}

/** Every statement that reads or writes data. Values are always parameters ($1…), never part of the text. */
export const AMBERX_SQL = Object.freeze({
  settingsAll: `SELECT key, value FROM ${DB_TABLES.settings} WHERE owner = $1 ORDER BY key`,
  settingGet: `SELECT value FROM ${DB_TABLES.settings} WHERE owner = $1 AND key = $2`,
  settingSet: `INSERT INTO ${DB_TABLES.settings} (owner, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  settingDelete: `DELETE FROM ${DB_TABLES.settings} WHERE owner = $1 AND key = $2`,
  /** one statement, so the settings are never seen half replaced: the keys not named go, the named ones are saved */
  settingsReplace: `WITH gone AS (DELETE FROM ${DB_TABLES.settings} WHERE owner = $1 AND key NOT IN (SELECT jsonb_object_keys($2::jsonb))) INSERT INTO ${DB_TABLES.settings} (owner, key, value) SELECT $1, e.key, e.value FROM jsonb_each($2::jsonb) AS e ON CONFLICT (owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  settingsClear: `DELETE FROM ${DB_TABLES.settings} WHERE owner = $1`,
  rowGet: `SELECT data FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 AND id = $3`,
  rowPut: `INSERT INTO ${DB_TABLES.rows} (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (owner, tbl, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
  rowDelete: `DELETE FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 AND id = $3`,
  rowIds: `SELECT id FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 ORDER BY id`,
  rowsOf: `SELECT tbl, id FROM ${DB_TABLES.rows} WHERE owner = $1 ORDER BY tbl, id`,
  rowsClear: `DELETE FROM ${DB_TABLES.rows} WHERE owner = $1`,
  docGet: `SELECT data FROM ${DB_TABLES.docs} WHERE owner = $1 AND name = $2`,
  docPut: `INSERT INTO ${DB_TABLES.docs} (owner, name, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (owner, name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
  docDelete: `DELETE FROM ${DB_TABLES.docs} WHERE owner = $1 AND name = $2`,
  docNames: `SELECT name FROM ${DB_TABLES.docs} WHERE owner = $1 ORDER BY name`,
  docsClear: `DELETE FROM ${DB_TABLES.docs} WHERE owner = $1`,
} as const);

/* ================================================================== types */

/** What the host hands in: a Postgres pool or client (`query(text, params)` answering `{ rows }`). */
export interface AmberxSql {
  query(text: string, params?: unknown[]): Promise<{ rows?: Array<Record<string, unknown>> } | null | undefined>;
}

export interface DbSettings {
  /** every saved setting of this owner */
  all(): Promise<Record<string, unknown>>;
  get(key: string, fallback?: unknown): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** save exactly these: a saved key that is not named goes */
  replace(values: Record<string, unknown>): Promise<void>;
  clear(): Promise<void>;
}

export interface DbTable {
  get(id: string, fallback?: unknown): Promise<unknown>;
  put(id: string, data: unknown): Promise<void>;
  delete(id: string): Promise<void>;
  ids(): Promise<string[]>;
}

/** One owner's data by path: what the shell (`ShellStore`) and the plugin loader (`PluginStore`) ask a store for. */
export interface DbStore {
  value(rel: string, fallback?: unknown): Promise<unknown>;
  set(rel: string, data: unknown): Promise<unknown>;
  delete(rel: string): Promise<unknown>;
  list(opts?: { prefix?: string; after?: string }): Promise<{ items: Array<{ path: string }>; next: string }>;
}

export interface AmberxDb {
  readonly frame: typeof DB_FRAME;
  /** make the tables (safe to run again) */
  migrate(): Promise<void>;
  settings(owner: string): DbSettings;
  table(owner: string, table: string): DbTable;
  store(owner: string): DbStore;
  /** everything an owner has saved, as paths */
  keys(owner: string): Promise<string[]>;
  /** remove everything an owner has saved; answers how many things went */
  purge(owner: string): Promise<number>;
}

export class AmberxDbError extends Error {
  code: DbCode;
  constructor(code: DbCode, message: string) { super(message); this.name = 'AmberxDbError'; this.code = code; }
}

/* ================================================================== helpers */

const OWNER_RE = /^[a-z][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DOC_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const ROW_SUFFIX = '.json';

const invalid = (message: string): never => { throw new AmberxDbError('invalid', message); };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const ownerOf = (owner: unknown): string => (typeof owner === 'string' && owner.length <= 128 && OWNER_RE.test(owner) ? owner : invalid(`"${String(owner)}" is not an owner (plugins/<id>)`));
const keyOf = (key: unknown): string => (typeof key === 'string' && KEY_RE.test(key) ? key : invalid(`"${String(key)}" is not a setting key`));
const nameOf = (what: string, name: unknown): string => (typeof name === 'string' && NAME_RE.test(name) ? name : invalid(`${what} "${String(name)}" must be letters, digits, dashes and underscores`));

/** What a value is saved as: its JSON text, handed to Postgres as a parameter. Only plain data can be saved. */
function saved(what: string, value: unknown): string {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { text = undefined; }
  if (text === undefined || value === null) return invalid(`${what} is not data that can be saved`);
  return text;
}

type Place = { kind: 'settings' } | { kind: 'row'; tbl: string; id: string } | { kind: 'doc'; name: string };

/** Where a path of `db.store(owner)` lives. Pure. */
export function placeOf(rel: unknown): Place {
  const p = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (p === DB_SETTINGS_PATH) return { kind: 'settings' };
  const parts = p.split('/');
  if (parts[0] === DB_TABLES_DIR) {
    const [, tbl = '', file = ''] = parts;
    if (parts.length !== 3 || !file.endsWith(ROW_SUFFIX)) return invalid(`"${p}" is not a row: ${DB_TABLES_DIR}/<table>/<row>${ROW_SUFFIX}`);
    return { kind: 'row', tbl: nameOf('table', tbl), id: nameOf('row id', file.slice(0, -ROW_SUFFIX.length)) };
  }
  if (p.length > 512 || !DOC_RE.test(p) || parts.some((s) => s === '.' || s === '..')) return invalid(`"${p}" is not a path`);
  return { kind: 'doc', name: p };
}

/* ================================================================== the database */

export function createAmberxDb(o: { sql: AmberxSql }): AmberxDb {
  const sql = o?.sql;
  if (!sql || typeof sql.query !== 'function') throw new AmberxDbError('not_available', 'Postgres on axHub is not available here');

  const q = async (text: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
    try {
      const r = await sql.query(text, params);
      return Array.isArray(r?.rows) ? r.rows : [];
    } catch (e) {
      if (e instanceof AmberxDbError) throw e;
      throw new AmberxDbError('failed', `Postgres on axHub did not take it: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const first = (rows: Array<Record<string, unknown>>, col: string, fallback: unknown) => (rows.length && rows[0]![col] !== undefined && rows[0]![col] !== null ? rows[0]![col] : fallback);

  const settings = (ownerIn: string): DbSettings => {
    const owner = ownerOf(ownerIn);
    return Object.freeze({
      all: async () => Object.fromEntries((await q(AMBERX_SQL.settingsAll, [owner])).map((r) => [String(r.key), r.value])),
      get: async (key: string, fallback: unknown = null) => first(await q(AMBERX_SQL.settingGet, [owner, keyOf(key)]), 'value', fallback),
      set: async (key: string, value: unknown) => { await q(AMBERX_SQL.settingSet, [owner, keyOf(key), saved(`setting "${key}"`, value)]); },
      delete: async (key: string) => { await q(AMBERX_SQL.settingDelete, [owner, keyOf(key)]); },
      replace: async (values: Record<string, unknown>) => {
        if (!isObj(values)) invalid('settings are saved as keys and values');
        for (const [k, v] of Object.entries(values)) { keyOf(k); saved(`setting "${k}"`, v); }
        await q(AMBERX_SQL.settingsReplace, [owner, saved('settings', values)]);
      },
      clear: async () => { await q(AMBERX_SQL.settingsClear, [owner]); },
    });
  };

  const table = (ownerIn: string, tableIn: string): DbTable => {
    const owner = ownerOf(ownerIn);
    const tbl = nameOf('table', tableIn);
    return Object.freeze({
      get: async (id: string, fallback: unknown = null) => first(await q(AMBERX_SQL.rowGet, [owner, tbl, nameOf('row id', id)]), 'data', fallback),
      put: async (id: string, data: unknown) => { await q(AMBERX_SQL.rowPut, [owner, tbl, nameOf('row id', id), saved(`row "${id}"`, data)]); },
      delete: async (id: string) => { await q(AMBERX_SQL.rowDelete, [owner, tbl, nameOf('row id', id)]); },
      ids: async () => (await q(AMBERX_SQL.rowIds, [owner, tbl])).map((r) => String(r.id)),
    });
  };

  const keys = async (ownerIn: string): Promise<string[]> => {
    const owner = ownerOf(ownerIn);
    const [hasSettings, rows, docs] = await Promise.all([q(AMBERX_SQL.settingsAll, [owner]), q(AMBERX_SQL.rowsOf, [owner]), q(AMBERX_SQL.docNames, [owner])]);
    return [
      ...(hasSettings.length ? [DB_SETTINGS_PATH] : []),
      ...rows.map((r) => `${DB_TABLES_DIR}/${String(r.tbl)}/${String(r.id)}${ROW_SUFFIX}`),
      ...docs.map((r) => String(r.name)),
    ].sort();
  };

  const purge = async (ownerIn: string): Promise<number> => {
    const owner = ownerOf(ownerIn);
    const had = (await keys(owner)).length;
    await q(AMBERX_SQL.settingsClear, [owner]);
    await q(AMBERX_SQL.rowsClear, [owner]);
    await q(AMBERX_SQL.docsClear, [owner]);
    return had;
  };

  const store = (ownerIn: string): DbStore => {
    const owner = ownerOf(ownerIn);
    const mine = settings(owner);
    return Object.freeze({
      value: async (rel: string, fallback: unknown = null) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') { const all = await mine.all(); return Object.keys(all).length ? all : fallback; }
        if (at.kind === 'row') return table(owner, at.tbl).get(at.id, fallback);
        return first(await q(AMBERX_SQL.docGet, [owner, at.name]), 'data', fallback);
      },
      set: async (rel: string, data: unknown) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') await mine.replace(data as Record<string, unknown>);
        else if (at.kind === 'row') await table(owner, at.tbl).put(at.id, data);
        else await q(AMBERX_SQL.docPut, [owner, at.name, saved(`"${at.name}"`, data)]);
        return { ok: true };
      },
      delete: async (rel: string) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') await mine.clear();
        else if (at.kind === 'row') await table(owner, at.tbl).delete(at.id);
        else await q(AMBERX_SQL.docDelete, [owner, at.name]);
        return { ok: true };
      },
      list: async (opts: { prefix?: string; after?: string } = {}) => {
        const prefix = opts.prefix ?? '';
        const after = opts.after ?? '';
        return { items: (await keys(owner)).filter((p) => p.startsWith(prefix) && p > after).map((path) => ({ path })), next: '' };
      },
    });
  };

  return Object.freeze({
    frame: DB_FRAME,
    migrate: async () => { for (const s of AMBERX_DB_SCHEMA) await q(s); },
    settings, table, store, keys, purge,
  });
}
