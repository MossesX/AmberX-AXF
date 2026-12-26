/**
 * amberx-db@1: where the AmberX shell, its apps and its plugins keep everything: Postgres on axHub, and nowhere else.
 *
 * Every app, every plugin and the shell is walled off in a schema of its own, and Postgres itself holds the wall:
 *
 *   ax_<owner>          one schema per owner (`apps/notes` is `ax_apps$notes`, `plugins/notes` is `ax_plugins$notes`,
 *                       the shell is `ax_plugins$amberx_shell`); the name comes from the checked owner, never free text
 *     amberx_settings   one row per setting: owner, key, value
 *     amberx_rows       one row per item of a data table: owner, tbl, id, data
 *     amberx_docs       one row per single saved thing that is not a table (the desktop arrangement): owner, name, data
 *     amberx_changes    who changed a setting the owner offers to others: at, by, key, old, new (append only)
 *     amberx_migrations the numbered migrations of the real tables the owner declared, when it declared any
 *     amberx_files      one row per photo, video or file the owner keeps (amberx-files@1): name, type, size, checksum,
 *                       who, when, folder, tags. Only the record: the bytes are on the file service's own volume
 *     amberx_file_grants which of those files the owner lets another owner read (a grant that can be taken back)
 *   axr_<db>_<n>        one role per schema, with rights in that schema only and nothing in public
 *   amberx_admin        the installer's own schema: the list of owners, the backups, and the few functions that make,
 *                       remove and restore a schema. Making schemas and roles needs rights the console's login must
 *                       not have, so those functions belong to `amberx_installer` and the login may only call them.
 *
 * `amberx-db-schema.sql` (the same text as `schemaSql()` here) sets all of that up. The installer runs it once per
 * database as a Postgres admin; it is safe to run again. It also moves what amberx-db@1 kept in three shared tables
 * into the schemas, in one transaction, comparing counts and contents, and keeps the old tables for 14 days in
 * `amberx_backup`. A move that does not match changes nothing.
 * The way back is one call by the same admin, `SELECT amberx_admin.unwall()`: every row goes back into the three
 * shared tables (counts compared), the schemas and roles go, and a host of the first version runs again; running the
 * set-up again puts the walls back. The installer uses it when the checkout it installs predates the walls.
 *
 * The login role can do nothing in a schema by itself. Every statement for an owner runs under the owner's role, taken
 * for that one transaction and gone with it, so a pooled connection never carries one owner's role into the next call,
 * also after an error; this file is the only place that asks for it. The stores' own statements (`AMBERX_SQL`) are
 * one call each: every schema has a function of its own (`amberx_do`) that belongs to the schema's role and runs as
 * it for that call only, so Postgres itself takes the role and gives it back, and a read or a save is one round trip,
 * as it was before the walls. Raw statements and migrations of an owner's real
 * tables are a transaction on a connection of their own (`BEGIN; SET LOCAL ROLE …; SET LOCAL search_path …`, the
 * statements, `COMMIT`). A statement sent without a role is refused by Postgres. An owner's own SQL cannot swap its
 * role for another's: the database gives nobody but the installer a language to write functions in, or `set_config`.
 *
 * Inside every schema every user is walled off from every other user, and Postgres holds that wall too (version 4;
 * Brett, Dec 25 2026: "it stays the same store with a field for whose it is"). It is one store for everyone:
 *
 *   user_id             on every row of every table of every schema (never a name: an account id of amberx-accounts@1,
 *                       or `console` for what belongs to the console itself and the owner). Postgres fills it in from
 *                       who is asking; a statement never has to name it.
 *   row level security  on and FORCED on every one of those tables, with one rule: a row is shown, changed, deleted
 *                       and saved only when its user_id is the user the statement was sent for (`amberx.user_id`, set
 *                       for one call or one transaction and gone with it). A statement that names nobody gets no
 *                       rows and saves none, instead of everybody's. Forced means the table's own owner is held too.
 *   every key and index starts with user_id: two users keep the same row id, and one user's lookups never walk
 *                       another's rows.
 *
 * The schema's own function (`amberx_do`) takes the user as its second argument and tells Postgres for that call; a
 * transaction for raw statements opens with it (`wallOpen`). `createAmberxDb({ sql, user })` asks the host who is
 * asking on every call: the host answers from the hub's signed answer for the request it is serving, and nobody
 * (null) means nothing is sent at all. `db.for(user)` is the same database for one named user, for the server's own
 * housekeeping. The owner's real tables get the same column, keys and rule from `migrationSql`.
 * Uninstalling for one user (`db.uninstall(owner)` as that user) backs up and removes that user's rows and nobody
 * else's; the schema and its role go only with the console's own uninstall when no other user has anything in it.
 * `amberx_admin.unwalled()` lists any table that lost the wall; `migrate()` refuses to start when there is one.
 * A database of version 3 is taken through by the same set-up: every row that was there becomes the console's.
 * The way back to version 3 is one call by the Postgres admin, `SELECT amberx_admin.unuser()`: the console's rows
 * stay where they are, what other users saved goes into the backups (user by user, kept 14 days, and put aside under
 * a name the version before cannot restore by mistake), the user id, the rule and the keys go back to what they
 * were. The installer uses it when the checkout it installs has the walls of Build 1 and not this one; running this
 * set-up again walls every user off again and a user's rows come back with `db.for(user).restore(owner)`.
 * The admin's views in public (what the VPS's own tools read and write: the landing tick, the sandbox gate) show and
 * change the console's rows only, so a row a user saved is never acted on as if the owner had asked.
 *
 * Everything the console has belongs to the owner's own account (version 5; the plan's step "move everything there
 * today into Brett's own account"). `SELECT amberx_admin.own('<account id>')`, run once by the Postgres admin with
 * the console stopped, hands every row that carries the console's id to that account, in every table of every
 * schema, in one transaction: each table is read before and after (count and contents, timestamps included) and a
 * table that does not read the same stops the whole hand-over with nothing changed. Only `user_id` changes; no row
 * is copied, rewritten or deleted. From then on `console` is the other name of that account: the function of every
 * schema reads it as the account, the admin's views show and change the account's rows, and this file opens raw
 * transactions with the account's id (`AMBERX_WALL_SQL.console`). So the console's own work, the owner's requests
 * and the VPS's tools carry on with the same rows, and nothing above this file changes what it calls them. Run
 * again it finds nothing to hand over, locks nothing and changes nothing. The way back is `amberx_admin.disown()`:
 * the same rows get the console's id again; the ways back to the versions before (`unuser`, `unwall`) do it first.
 *
 * Nothing here opens a connection, reads a credential or touches a disk. The host (axHub's side) hands in `sql`, a
 * Postgres pool (`query(text, params)` and `connect()`); the connection and its credentials stay on axHub. Every
 * statement this file sends for the stores is in `AMBERX_WALL_SQL` (which names one of `AMBERX_SQL`, kept by the
 * installer in the database) or is `wallOpen(…)`, with values only as parameters.
 *
 * `db.store(owner)` is the same data by path, the way the shell and the plugin loader ask for it: `settings.json` is
 * the owner's settings rows, `tables/<table>/<row>.json` is a row, any other path is a doc. Those names are only
 * addresses: no file of that name is ever written.
 *
 * Sharing is never by reading each other's tables. An owner offers settings by name (`db.offer`): who may read each,
 * who may change it, and a check every new value must pass; `db.shared(asker, owner)` is the only way across, and
 * every change is logged in the owner's `amberx_changes`. Nothing is offered by default. Data that is shared on
 * purpose gets an owner, and so a schema, of its own (`shared/<id>`).
 *
 * An owner that needs real tables declares them as numbered migrations (`db.install(owner, { migrations })`); they are
 * made in its own schema under its own role, and `db.run(owner, …)` reads and writes them. Small ones need none.
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const DB_FRAME = 'amberx-db@1';
export const DB_SCHEMA_FILE = 'amberx-db-schema.sql';
/** 1 was three shared tables told apart by an owner column; 2 is a schema and a role per owner; 3 adds the file records; 4 walls every user off inside every schema (a user id on every row, row level security forced on); 5 lets everything the console has be handed to the owner's own account (`amberx_admin.own()`), with the console's id kept as its other name. */
export const DB_SCHEMA_VERSION = 5;
/**
 * Whose a row is (amberx-db@1, version 4): every row of every table in every owner's schema carries the user id of
 * the person it belongs to, and Postgres itself shows a statement only the rows of the user it was sent for.
 */
export const DB_USER_COLUMN = 'user_id';
/** The setting Postgres reads the asking user from. It is set for one call or one transaction and gone with it. */
export const DB_USER_SETTING = 'amberx.user_id';
/**
 * The user id of what belongs to the console itself and not to a person: who has an account, what is installed, the
 * server's settings, and everything that was saved before rows had a user. The owner (a hub admin) works under it.
 */
export const DB_CONSOLE_USER = 'console';
/** A user id: an account id of amberx-accounts@1 (never a name), or the console's own. */
export const DB_USER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** The tables every owner's schema holds. */
export const DB_TABLES = Object.freeze({ settings: 'amberx_settings', rows: 'amberx_rows', docs: 'amberx_docs', changes: 'amberx_changes', migrations: 'amberx_migrations', files: 'amberx_files', grants: 'amberx_file_grants' } as const);
/** The installer's own names in Postgres. */
export const DB_ADMIN = Object.freeze({ schema: 'amberx_admin', role: 'amberx_installer', backup: 'amberx_backup', schemaPrefix: 'ax_', rolePrefix: 'axr_' } as const);
/** How long a backup is kept: the old shared tables after the move, and what an uninstall removed. */
export const DB_BACKUP_DAYS = 14;
/** The longest owner that can have a schema (a Postgres name is at most 63 bytes). */
export const DB_OWNER_MAX = 60;
/** The path that means "this owner's settings" in `db.store(owner)` (the plugin contract's PLUGIN_SETTINGS_DOC). */
export const DB_SETTINGS_PATH = 'settings.json';
/** `tables/<table>/<row>.json` means a row in `db.store(owner)` (the plugin contract's PLUGIN_TABLES_DIR). */
export const DB_TABLES_DIR = 'tables';
export const DB_CODES = Object.freeze(['not_available', 'invalid', 'failed', 'refused'] as const);
export type DbCode = (typeof DB_CODES)[number];
/** What a confirm before an uninstall says about the data (the end of a sentence that names what is removed). */
export const DB_UNINSTALL_NOTE = `their schemas and roles in the database, and their files, are removed after a backup that can be restored for ${DB_BACKUP_DAYS} days. Nothing another user saved in them is touched: while somebody else still has data there, only yours goes.`;

/** Every statement that reads or writes an owner's data. Values are always parameters ($1…), never part of the text. */
export const AMBERX_SQL = Object.freeze({
  settingsAll: `SELECT key, value FROM ${DB_TABLES.settings} WHERE owner = $1 ORDER BY key`,
  settingGet: `SELECT value FROM ${DB_TABLES.settings} WHERE owner = $1 AND key = $2`,
  settingSet: `INSERT INTO ${DB_TABLES.settings} (owner, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  settingDelete: `DELETE FROM ${DB_TABLES.settings} WHERE owner = $1 AND key = $2`,
  /** one statement, so the settings are never seen half replaced: the keys not named go, the named ones are saved */
  settingsReplace: `WITH gone AS (DELETE FROM ${DB_TABLES.settings} WHERE owner = $1 AND key NOT IN (SELECT jsonb_object_keys($2::jsonb))) INSERT INTO ${DB_TABLES.settings} (owner, key, value) SELECT $1, e.key, e.value FROM jsonb_each($2::jsonb) AS e ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  settingsClear: `DELETE FROM ${DB_TABLES.settings} WHERE owner = $1`,
  rowGet: `SELECT data FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 AND id = $3`,
  rowPut: `INSERT INTO ${DB_TABLES.rows} (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (user_id, owner, tbl, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
  rowDelete: `DELETE FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 AND id = $3`,
  rowIds: `SELECT id FROM ${DB_TABLES.rows} WHERE owner = $1 AND tbl = $2 ORDER BY id`,
  rowsOf: `SELECT tbl, id FROM ${DB_TABLES.rows} WHERE owner = $1 ORDER BY tbl, id`,
  rowsClear: `DELETE FROM ${DB_TABLES.rows} WHERE owner = $1`,
  docGet: `SELECT data FROM ${DB_TABLES.docs} WHERE owner = $1 AND name = $2`,
  docPut: `INSERT INTO ${DB_TABLES.docs} (owner, name, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
  docDelete: `DELETE FROM ${DB_TABLES.docs} WHERE owner = $1 AND name = $2`,
  docNames: `SELECT name FROM ${DB_TABLES.docs} WHERE owner = $1 ORDER BY name`,
  docsClear: `DELETE FROM ${DB_TABLES.docs} WHERE owner = $1`,
  /** a setting changed by somebody the owner let in: saved and logged in one statement */
  sharedSet: `WITH was AS (SELECT value FROM ${DB_TABLES.settings} WHERE owner = $1 AND key = $2), put AS (INSERT INTO ${DB_TABLES.settings} (owner, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()) INSERT INTO ${DB_TABLES.changes} (by, key, old, new) VALUES ($4, $2, (SELECT value FROM was), $3::jsonb)`,
  changesOf: `SELECT id, at, by, key, old, new FROM ${DB_TABLES.changes} ORDER BY id DESC LIMIT 500`,
  migrationsOf: `SELECT version FROM ${DB_TABLES.migrations} ORDER BY version`,
  migrationPut: `INSERT INTO ${DB_TABLES.migrations} (version) VALUES ($1::integer)`,
  /** a file's record, whole, as one JSON parameter (amberx-files@1); the bytes are never here */
  filePut: `INSERT INTO ${DB_TABLES.files} (id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at) SELECT r.id, r.name, coalesce(r.folder, $2), coalesce(r.mime, $2), r.kind, r.size, coalesce(r.sha256, $2), coalesce(r.who, $2), coalesce(r.tags, jsonb_build_array()), r.state, coalesce(r.meta, jsonb_build_object()), coalesce(r.created_at, now()), r.trashed_at FROM jsonb_to_record($1::jsonb) AS r(id text, name text, folder text, mime text, kind text, size bigint, sha256 text, who text, tags jsonb, state text, meta jsonb, created_at timestamptz, trashed_at timestamptz) ON CONFLICT (user_id, id) DO UPDATE SET name = EXCLUDED.name, folder = EXCLUDED.folder, mime = EXCLUDED.mime, kind = EXCLUDED.kind, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, tags = EXCLUDED.tags, state = EXCLUDED.state, meta = EXCLUDED.meta, trashed_at = EXCLUDED.trashed_at`,
  fileGet: `SELECT id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at FROM ${DB_TABLES.files} WHERE id = $1`,
  filesAll: `SELECT id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at FROM ${DB_TABLES.files} ORDER BY created_at DESC, id LIMIT 20000`,
  fileDelete: `DELETE FROM ${DB_TABLES.files} WHERE id = $1`,
  fileUsage: `SELECT state, count(*) AS files, coalesce(sum(size), 0) AS bytes FROM ${DB_TABLES.files} GROUP BY state`,
  grantPut: `INSERT INTO ${DB_TABLES.grants} (file, grantee, who) VALUES ($1, $2, $3) ON CONFLICT (user_id, file, grantee) DO NOTHING`,
  grantGet: `SELECT file FROM ${DB_TABLES.grants} WHERE file = $1 AND grantee = $2`,
  grantDelete: `DELETE FROM ${DB_TABLES.grants} WHERE file = $1 AND grantee = $2`,
  grantsOf: `SELECT file, grantee, who, at FROM ${DB_TABLES.grants} ORDER BY file, grantee`,
} as const);

/**
 * What the installer runs once per database, as a Postgres admin, with the console's login role named
 * (`psql -v login=<role>`; `bootstrapSql(login)` for a client that is not psql). One transaction; safe to run again.
 */
const BOOTSTRAP_TEXT = `BEGIN;
SET LOCAL client_min_messages = warning;
SELECT set_config('amberx.login', :'login', true);

DO $boot$
DECLARE login text := current_setting('amberx.login'); db text := current_database();
BEGIN
  IF login !~ '^[a-z_][a-z0-9_]{0,62}$' OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = login AND NOT rolsuper) THEN
    RAISE EXCEPTION 'amberx-db: "%" is not the login role of this database', login;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'amberx_installer') THEN CREATE ROLE amberx_installer NOLOGIN CREATEROLE; END IF;
  EXECUTE format('ALTER DATABASE %I OWNER TO amberx_installer', db);
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', db);
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM %I', db, login);
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', db, login);
  EXECUTE format('ALTER ROLE %I NOINHERIT', login);
  REVOKE ALL ON SCHEMA public FROM PUBLIC;
  EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', login);
  REVOKE ALL ON LANGUAGE plpgsql, sql FROM PUBLIC;
  GRANT USAGE ON LANGUAGE plpgsql, sql TO amberx_installer;
  REVOKE ALL ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
END $boot$;

SET LOCAL ROLE amberx_installer;

CREATE SCHEMA IF NOT EXISTS amberx_admin;
REVOKE ALL ON SCHEMA amberx_admin FROM PUBLIC;

CREATE TABLE IF NOT EXISTS amberx_admin.meta (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS amberx_admin.owners (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner TEXT NOT NULL UNIQUE,
  schema_name TEXT NOT NULL UNIQUE,
  role_name TEXT NOT NULL UNIQUE,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS amberx_admin.backups (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner TEXT NOT NULL,
  reason TEXT NOT NULL,
  things INTEGER NOT NULL,
  data JSONB NOT NULL,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  keep_until TIMESTAMPTZ NOT NULL,
  restored_at TIMESTAMPTZ
);
ALTER TABLE amberx_admin.backups ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT 'console';
ALTER TABLE amberx_admin.backups ADD COLUMN IF NOT EXISTS whole BOOLEAN NOT NULL DEFAULT true;
UPDATE amberx_admin.backups SET owner = split_part(owner, ' user ', 1) WHERE owner LIKE '% user %';
DROP INDEX IF EXISTS amberx_admin.backups_owner;
CREATE INDEX IF NOT EXISTS backups_user_owner ON amberx_admin.backups (user_id, owner, id DESC);
DROP FUNCTION IF EXISTS amberx_admin.run(text, text, boolean, text, text, text, text);
DROP FUNCTION IF EXISTS amberx_admin.uninstall(text);
DROP FUNCTION IF EXISTS amberx_admin.restore(text);
CREATE TABLE IF NOT EXISTS amberx_admin.statements (
  name TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  answers BOOLEAN NOT NULL
);
DELETE FROM amberx_admin.statements;
/*STATEMENTS*/

CREATE OR REPLACE FUNCTION amberx_admin.schema_for(p_owner text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_owner IS NULL OR length(p_owner) > 60 OR p_owner !~ '^[a-z][a-z0-9-]*(/[a-z0-9][a-z0-9-]*)*$' THEN
    RAISE EXCEPTION 'amberx-db: "%" is not an owner that can have a schema', p_owner USING ERRCODE = '22023';
  END IF;
  RETURN 'ax_' || replace(replace(p_owner, '/', '$'), '-', '_');
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.ready() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT (value #>> '{}')::integer FROM amberx_admin.meta WHERE key = 'version'
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.console_user() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT coalesce((SELECT m.value ->> 'account' FROM amberx_admin.meta m WHERE m.key = 'owner'), 'console')
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.owned() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT m.value FROM amberx_admin.meta m WHERE m.key = 'owner'
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.lookup(p_owner text) RETURNS TABLE (schema_name text, role_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT o.schema_name, o.role_name FROM amberx_admin.owners o WHERE o.owner = p_owner
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.statement(p_name text) RETURNS TABLE (body text, answers boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT t.body, t.answers FROM amberx_admin.statements t WHERE t.name = p_name
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; c text; k text[] := CASE TG_TABLE_NAME WHEN 'amberx_settings' THEN ARRAY['key', 'value'] WHEN 'amberx_rows' THEN ARRAY['id', 'data'] ELSE ARRAY['name', 'data'] END;
  o jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END; w jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
BEGIN
  -- waits while the rows are being handed to the owner account (own, disown), then asks whose the console's rows are
  PERFORM pg_advisory_xact_lock_shared(hashtext('amberx_admin.owner'));
  c := amberx_admin.console_user();
  IF TG_OP = 'INSERT' THEN
    SELECT i.schema_name INTO s FROM amberx_admin.install(w ->> 'owner') i;
    EXECUTE format('INSERT INTO %I.%I SELECT * FROM jsonb_populate_record(NULL::%I.%I, $1) ON CONFLICT DO NOTHING', s, TG_TABLE_NAME, s, TG_TABLE_NAME)
      USING w || jsonb_build_object('updated_at', coalesce(nullif(w -> 'updated_at', 'null'::jsonb), to_jsonb(now())), 'user_id', c);
    RETURN NEW;
  END IF;
  SELECT l.schema_name INTO STRICT s FROM amberx_admin.lookup(o ->> 'owner') l;
  IF TG_OP = 'DELETE' THEN
    EXECUTE format('DELETE FROM %I.%I WHERE user_id = $4 AND %I = $1 AND ($2 OR tbl = $3)', s, TG_TABLE_NAME, k[1]) USING o ->> k[1], TG_TABLE_NAME <> 'amberx_rows', o ->> 'tbl', c;
    RETURN OLD;
  END IF;
  IF w ->> 'owner' <> o ->> 'owner' OR w ->> k[1] <> o ->> k[1] OR coalesce(w ->> 'tbl', '') <> coalesce(o ->> 'tbl', '') THEN
    RAISE EXCEPTION 'amberx-db: a row keeps its owner and its key';
  END IF;
  EXECUTE format('UPDATE %I.%I SET %I = $1, updated_at = $2 WHERE user_id = $6 AND %I = $3 AND ($4 OR tbl = $5)', s, TG_TABLE_NAME, k[2], k[1])
    USING w -> k[2], (w ->> 'updated_at')::timestamptz, o ->> k[1], TG_TABLE_NAME <> 'amberx_rows', o ->> 'tbl', c;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.everything(p_table text) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE o record;
BEGIN
  IF p_table NOT IN ('amberx_settings', 'amberx_rows', 'amberx_docs') THEN RAISE EXCEPTION 'amberx-db: "%" is not a table every owner has', p_table; END IF;
  FOR o IN SELECT w.schema_name FROM amberx_admin.owners w ORDER BY w.id LOOP
    RETURN QUERY EXECUTE format('SELECT to_jsonb(x) FROM %I.%I x WHERE x.user_id = $1', o.schema_name, p_table) USING amberx_admin.console_user();
  END LOOP;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.installed() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT o.owner FROM amberx_admin.owners o
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.make_files(p_schema text, p_role text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I.amberx_files (id TEXT NOT NULL CHECK (id ~ ''^[a-z0-9]{20,40}$''), name TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '''', mime TEXT NOT NULL, kind TEXT NOT NULL, size BIGINT NOT NULL CHECK (size >= 0), sha256 TEXT NOT NULL DEFAULT '''', who TEXT NOT NULL DEFAULT '''', tags JSONB NOT NULL DEFAULT ''[]'', state TEXT NOT NULL CHECK (state IN (''uploading'', ''ready'', ''trashed'')), meta JSONB NOT NULL DEFAULT ''{}'', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), trashed_at TIMESTAMPTZ, user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, id))', p_schema);
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I.amberx_file_grants (file TEXT NOT NULL, grantee TEXT NOT NULL, who TEXT NOT NULL DEFAULT '''', at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, file, grantee))', p_schema);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.amberx_files, %I.amberx_file_grants TO %I', p_schema, p_schema, p_role);
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.make_users(p_schema text, p_table text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE rel oid := to_regclass(format('%I.%I', p_schema, p_table)); att smallint; i record; pol text;
  rule text := '(user_id = current_setting(''amberx.user_id''::text, true))';
BEGIN
  IF rel IS NULL THEN RETURN; END IF;
  -- every step is taken only when it is missing: on a database that is already walled this changes and locks nothing
  IF NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = rel AND a.attname = 'user_id' AND NOT a.attisdropped) THEN
    EXECUTE format('ALTER TABLE %I.%I ADD COLUMN user_id TEXT', p_schema, p_table);
    EXECUTE format('UPDATE %I.%I SET user_id = ''console''', p_schema, p_table);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = rel AND a.attname = 'user_id' AND NOT a.attisdropped AND a.attnotnull AND a.atthasdef) THEN
    EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN user_id SET DEFAULT current_setting(''amberx.user_id'', true), ALTER COLUMN user_id SET NOT NULL', p_schema, p_table);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid = rel AND c.conname = 'amberx_user_id') THEN
    EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT amberx_user_id CHECK (user_id ~ ''^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'')', p_schema, p_table);
  END IF;
  SELECT a.attnum INTO STRICT att FROM pg_attribute a WHERE a.attrelid = rel AND a.attname = 'user_id' AND NOT a.attisdropped;
  FOR i IN SELECT ic.relname AS name, x.indisprimary, x.indisunique, c.conname, 0 = ANY (x.indkey::smallint[]) AS computed,
      (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.n) FROM unnest(x.indkey::smallint[]) WITH ORDINALITY AS k(attnum, n) JOIN pg_attribute a ON a.attrelid = rel AND a.attnum = k.attnum) AS cols
    FROM pg_index x JOIN pg_class ic ON ic.oid = x.indexrelid LEFT JOIN pg_constraint c ON c.conindid = x.indexrelid AND c.conrelid = rel AND c.contype IN ('p', 'u')
    WHERE x.indrelid = rel AND NOT (att = ANY (x.indkey::smallint[])) ORDER BY 1 LOOP
    IF i.computed OR i.cols IS NULL THEN RAISE EXCEPTION 'amberx-db: index % of %.% is not on plain columns, so it cannot be given the user id', i.name, p_schema, p_table; END IF;
    IF i.conname IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', p_schema, p_table, i.conname);
      EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s (user_id, %s)', p_schema, p_table, i.conname, CASE WHEN i.indisprimary THEN 'PRIMARY KEY' ELSE 'UNIQUE' END, i.cols);
    ELSE
      EXECUTE format('DROP INDEX %I.%I', p_schema, i.name);
      EXECUTE format('CREATE %s INDEX %I ON %I.%I (user_id, %s)', CASE WHEN i.indisunique THEN 'UNIQUE' ELSE '' END, i.name, p_schema, p_table, i.cols);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_index x WHERE x.indrelid = rel AND x.indkey[0] = att) THEN
    EXECUTE format('CREATE INDEX %I ON %I.%I (user_id)', left(p_table, 50) || '_user_id_idx', p_schema, p_table);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid = rel AND c.relrowsecurity AND c.relforcerowsecurity) THEN
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', p_schema, p_table);
  END IF;
  -- the one rule, exactly: a rule that was changed is made again, and any other rule on the table goes
  FOR pol IN SELECT p.polname FROM pg_policy p WHERE p.polrelid = rel AND p.polname NOT IN ('amberx_user', 'amberx_installer') LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', pol, p_schema, p_table);
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = rel AND p.polname = 'amberx_user' AND p.polcmd = '*' AND p.polpermissive AND p.polroles = '{0}'::oid[]
      AND pg_get_expr(p.polqual, rel) = rule AND pg_get_expr(p.polwithcheck, rel) = rule) THEN
    EXECUTE format('DROP POLICY IF EXISTS amberx_user ON %I.%I', p_schema, p_table);
    EXECUTE format('CREATE POLICY amberx_user ON %I.%I USING (user_id = current_setting(''amberx.user_id'', true)) WITH CHECK (user_id = current_setting(''amberx.user_id'', true))', p_schema, p_table);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = rel AND p.polname = 'amberx_installer' AND p.polcmd = '*' AND p.polpermissive
      AND p.polroles = ARRAY[(SELECT r.oid FROM pg_roles r WHERE r.rolname = 'amberx_installer')] AND pg_get_expr(p.polqual, rel) = 'true' AND pg_get_expr(p.polwithcheck, rel) = 'true') THEN
    EXECUTE format('DROP POLICY IF EXISTS amberx_installer ON %I.%I', p_schema, p_table);
    EXECUTE format('CREATE POLICY amberx_installer ON %I.%I TO amberx_installer USING (true) WITH CHECK (true)', p_schema, p_table);
  END IF;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.make_walls(p_schema text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE t text; fk text; g oid := to_regclass(format('%I.amberx_file_grants', p_schema));
BEGIN
  IF g IS NOT NULL THEN
    FOR fk IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = g AND c.contype = 'f' AND cardinality(c.conkey) = 1 LOOP
      EXECUTE format('ALTER TABLE %I.amberx_file_grants DROP CONSTRAINT %I', p_schema, fk);
    END LOOP;
  END IF;
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = p_schema AND c.relkind = 'r' AND c.relname <> 'amberx_migrations' ORDER BY 1 LOOP
    PERFORM amberx_admin.make_users(p_schema, t);
  END LOOP;
  IF g IS NOT NULL AND NOT EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid = g AND c.contype = 'f') THEN
    EXECUTE format('ALTER TABLE %I.amberx_file_grants ADD CONSTRAINT amberx_file_grants_file_fkey FOREIGN KEY (user_id, file) REFERENCES %I.amberx_files (user_id, id) ON DELETE CASCADE', p_schema, p_schema);
  END IF;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.make_do(p_schema text, p_role text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE t record; q text; src text := ''; login text; nl text := chr(10); c text := amberx_admin.console_user();
BEGIN
  SELECT value #>> '{}' INTO STRICT login FROM amberx_admin.meta WHERE key = 'login';
  FOR t IN SELECT w.name, w.body, w.answers FROM amberx_admin.statements w ORDER BY w.name LOOP
    q := replace(replace(replace(replace(format(t.body, p_schema), '$1', 'p1'), '$2', 'p2'), '$3', 'p3'), '$4', 'p4');
    src := src || format('    WHEN %L THEN %s;', t.name, CASE WHEN t.answers THEN 'RETURN QUERY SELECT to_jsonb(x) FROM (' || q || ') x' ELSE q END) || nl;
  END LOOP;
  EXECUTE format('DROP FUNCTION IF EXISTS %I.amberx_do(text, text, text, text, text)', p_schema);
  EXECUTE format('CREATE OR REPLACE FUNCTION %I.amberx_do(p_name text, p_user text, p1 text DEFAULT NULL, p2 text DEFAULT NULL, p3 text DEFAULT NULL, p4 text DEFAULT NULL) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS %L',
    p_schema, 'BEGIN' || nl
      || '  IF p_user IS NULL OR p_user !~ ''^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'' THEN RAISE EXCEPTION ''amberx-db: nobody is asking, so there is nothing to read or save'' USING ERRCODE = ''42501''; END IF;' || nl
      || CASE WHEN c <> 'console' THEN format('  IF p_user = ''console'' THEN p_user := %L; END IF;', c) || nl ELSE '' END
      || '  EXECUTE ''SET LOCAL amberx.user_id = '' || quote_literal(p_user);' || nl
      || '  CASE p_name' || nl || src || '    ELSE RAISE EXCEPTION ''amberx-db: "%" is not a statement of the stores'', p_name USING ERRCODE = ''22023'';' || nl || '  END CASE;' || nl || 'END');
  EXECUTE format('ALTER FUNCTION %I.amberx_do(text, text, text, text, text, text) OWNER TO %I', p_schema, p_role);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.amberx_do(text, text, text, text, text, text) FROM PUBLIC', p_schema);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.amberx_do(text, text, text, text, text, text) TO %I', p_schema, login);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', p_schema, login);
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.install(p_owner text) RETURNS TABLE (schema_name text, role_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text := amberx_admin.schema_for(p_owner); r text; n bigint; login text;
BEGIN
  RETURN QUERY SELECT o.schema_name, o.role_name FROM amberx_admin.owners o WHERE o.owner = p_owner;
  IF FOUND THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  RETURN QUERY SELECT o.schema_name, o.role_name FROM amberx_admin.owners o WHERE o.owner = p_owner;
  IF FOUND THEN RETURN; END IF;
  SELECT value #>> '{}' INTO STRICT login FROM amberx_admin.meta WHERE key = 'login';
  INSERT INTO amberx_admin.owners (owner, schema_name, role_name) VALUES (p_owner, s, 'pending ' || p_owner) RETURNING id INTO n;
  r := format('axr_%s_%s', (SELECT d.oid FROM pg_database d WHERE d.datname = current_database()), n);
  UPDATE amberx_admin.owners o SET role_name = r WHERE o.id = n;
  EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', r);
  EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, login);
  EXECUTE format('GRANT %I TO amberx_installer WITH INHERIT TRUE, SET TRUE', r);
  EXECUTE format('CREATE SCHEMA %I', s);
  EXECUTE format('CREATE TABLE %I.amberx_settings (owner TEXT NOT NULL CHECK (owner = %L), key TEXT NOT NULL, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, owner, key))', s, p_owner);
  EXECUTE format('CREATE TABLE %I.amberx_rows (owner TEXT NOT NULL CHECK (owner = %L), tbl TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, owner, tbl, id))', s, p_owner);
  EXECUTE format('CREATE TABLE %I.amberx_docs (owner TEXT NOT NULL CHECK (owner = %L), name TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, owner, name))', s, p_owner);
  EXECUTE format('CREATE TABLE %I.amberx_changes (id BIGINT GENERATED BY DEFAULT AS IDENTITY, at TIMESTAMPTZ NOT NULL DEFAULT now(), by TEXT NOT NULL, key TEXT NOT NULL, old JSONB, new JSONB, user_id TEXT NOT NULL DEFAULT current_setting(''amberx.user_id'', true), PRIMARY KEY (user_id, id))', s);
  EXECUTE format('CREATE TABLE %I.amberx_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())', s);
  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA %I TO %I', s, r);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.amberx_settings, %I.amberx_rows, %I.amberx_docs TO %I', s, s, s, r);
  EXECUTE format('GRANT SELECT, INSERT ON %I.amberx_changes, %I.amberx_migrations TO %I', s, s, r);
  PERFORM amberx_admin.make_files(s, r);
  PERFORM amberx_admin.make_walls(s);
  PERFORM amberx_admin.make_do(s, r);
  RETURN QUERY SELECT s, r;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.run(p_owner text, p_name text, p_make boolean, p_user text, p1 text DEFAULT NULL, p2 text DEFAULT NULL, p3 text DEFAULT NULL, p4 text DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; r text; q text; a boolean;
BEGIN
  IF p_user IS NULL OR p_user !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' THEN RAISE EXCEPTION 'amberx-db: nobody is asking, so there is nothing to read or save' USING ERRCODE = '42501'; END IF;
  IF p_user = 'console' THEN p_user := amberx_admin.console_user(); END IF;
  SELECT l.schema_name, l.role_name INTO s, r FROM amberx_admin.lookup(p_owner) l;
  IF NOT FOUND THEN
    IF NOT p_make THEN RETURN; END IF;
    SELECT i.schema_name, i.role_name INTO s, r FROM amberx_admin.install(p_owner) i;
  END IF;
  SELECT t.body, t.answers INTO q, a FROM amberx_admin.statement(p_name) t;
  IF NOT FOUND THEN RAISE EXCEPTION 'amberx-db: "%" is not a statement of the stores', p_name USING ERRCODE = '22023'; END IF;
  EXECUTE 'SET LOCAL amberx.user_id = ' || quote_literal(p_user);
  EXECUTE format('SET LOCAL ROLE %I', r);
  IF a THEN
    RETURN QUERY EXECUTE format('SELECT to_jsonb(x) FROM (' || q || ') x', s) USING p1, p2, p3, p4;
  ELSE
    EXECUTE format(q, s) USING p1, p2, p3, p4;
  END IF;
  SET LOCAL ROLE NONE;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.users(p_owner text) RETURNS SETOF text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; q text;
BEGIN
  SELECT o.schema_name INTO s FROM amberx_admin.owners o WHERE o.owner = p_owner;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT string_agg(format('SELECT user_id FROM %I.%I', s, c.relname), ' UNION ') INTO q
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = s AND c.relkind = 'r' AND c.relname <> 'amberx_migrations';
  IF q IS NOT NULL THEN RETURN QUERY EXECUTE 'SELECT u.user_id FROM (' || q || ') u ORDER BY 1'; END IF;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.unwalled() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT n.nspname || '.' || c.relname
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attribute u ON u.attrelid = c.oid AND u.attname = 'user_id' AND NOT u.attisdropped
  WHERE c.relkind = 'r' AND c.relname <> 'amberx_migrations' AND n.nspname IN (SELECT o.schema_name FROM amberx_admin.owners o)
    AND (NOT (c.relrowsecurity AND c.relforcerowsecurity) OR u.attnum IS NULL OR NOT u.attnotnull
      OR NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'amberx_user')
      OR EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname NOT IN ('amberx_user', 'amberx_installer'))
      OR EXISTS (SELECT FROM pg_index x WHERE x.indrelid = c.oid AND NOT (u.attnum = ANY (x.indkey::smallint[]))))
  ORDER BY 1
$fn$;

CREATE OR REPLACE FUNCTION amberx_admin.take(p_owner text, p_schema text, p_user text, p_whole boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE t text; part jsonb; extra jsonb := '{}'::jsonb; dump jsonb := '{}'::jsonb; n integer; total integer := 0; kept integer := 0; real_tables text[];
BEGIN
  FOREACH t IN ARRAY ARRAY['amberx_settings', 'amberx_rows', 'amberx_docs', 'amberx_changes', 'amberx_files', 'amberx_file_grants'] LOOP
    IF NOT p_whole AND t IN ('amberx_files', 'amberx_file_grants') THEN
      part := '[]'::jsonb;
    ELSE
      EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM %I.%I x WHERE x.user_id = $1', p_schema, t) INTO part USING p_user;
    END IF;
    dump := dump || jsonb_build_object(t, part);
    total := total + jsonb_array_length(part);
  END LOOP;
  SELECT coalesce(array_agg(c.relname::text ORDER BY c.relname), '{}') INTO real_tables FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = p_schema AND c.relkind = 'r' AND left(c.relname, 7) <> 'amberx_';
  FOREACH t IN ARRAY real_tables LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM %I.%I x WHERE x.user_id = $1', p_schema, t) INTO part USING p_user;
    extra := extra || jsonb_build_object(t, part);
    total := total + jsonb_array_length(part);
  END LOOP;
  IF NOT p_whole THEN
    EXECUTE format('UPDATE %I.amberx_files SET meta = meta || jsonb_build_object(''uninstalled'', state), state = ''trashed'', trashed_at = now() WHERE user_id = $1 AND state <> ''trashed''', p_schema) USING p_user;
    GET DIAGNOSTICS kept = ROW_COUNT;
  END IF;
  n := least(jsonb_array_length(dump -> 'amberx_settings'), 1) + jsonb_array_length(dump -> 'amberx_rows') + jsonb_array_length(dump -> 'amberx_docs') + jsonb_array_length(dump -> 'amberx_files') + kept;
  IF total > 0 OR kept > 0 THEN
    INSERT INTO amberx_admin.backups (owner, reason, things, data, keep_until, user_id, whole) VALUES (p_owner, 'uninstall', n, dump || jsonb_build_object('tables', extra), now() + interval '14 days', p_user, p_whole);
  END IF;
  FOREACH t IN ARRAY ARRAY['amberx_file_grants', 'amberx_files', 'amberx_settings', 'amberx_rows', 'amberx_docs', 'amberx_changes'] || real_tables LOOP
    CONTINUE WHEN NOT p_whole AND t IN ('amberx_files', 'amberx_file_grants');
    EXECUTE format('DELETE FROM %I.%I WHERE user_id = $1', p_schema, t) USING p_user;
  END LOOP;
  RETURN n;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.drop_owner(p_owner text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; r text; u text; n integer := 0;
BEGIN
  SELECT o.schema_name, o.role_name INTO s, r FROM amberx_admin.owners o WHERE o.owner = p_owner;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR u IN SELECT x FROM amberx_admin.users(p_owner) x LOOP
    n := n + amberx_admin.take(p_owner, s, u, true);
  END LOOP;
  DELETE FROM amberx_admin.owners o WHERE o.owner = p_owner;
  EXECUTE format('DROP SCHEMA %I CASCADE', s);
  EXECUTE format('DROP ROLE %I', r);
  RETURN n;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.uninstall(p_owner text, p_user text) RETURNS TABLE (things integer, dropped boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; n integer; gone boolean;
BEGIN
  IF p_user IS NULL OR p_user !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' THEN RAISE EXCEPTION 'amberx-db: nobody is asking, so there is nothing to remove' USING ERRCODE = '42501'; END IF;
  IF p_user = 'console' THEN p_user := amberx_admin.console_user(); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  SELECT o.schema_name INTO s FROM amberx_admin.owners o WHERE o.owner = p_owner;
  IF NOT FOUND THEN RETURN QUERY SELECT 0, false; RETURN; END IF;
  gone := p_user = amberx_admin.console_user() AND NOT EXISTS (SELECT FROM amberx_admin.users(p_owner) x WHERE x <> p_user);
  IF gone THEN
    n := amberx_admin.drop_owner(p_owner);
  ELSE
    n := amberx_admin.take(p_owner, s, p_user, false);
  END IF;
  RETURN QUERY SELECT n, gone;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.restore(p_owner text, p_user text) RETURNS TABLE (things integer, whole boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE s text; b amberx_admin.backups%ROWTYPE; t text; n integer; part jsonb;
BEGIN
  IF p_user IS NULL OR p_user !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' THEN RAISE EXCEPTION 'amberx-db: nobody is asking, so there is nothing to restore' USING ERRCODE = '42501'; END IF;
  IF p_user = 'console' THEN p_user := amberx_admin.console_user(); END IF;
  SELECT * INTO b FROM amberx_admin.backups k WHERE k.owner = p_owner AND k.user_id = p_user AND k.restored_at IS NULL ORDER BY k.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'amberx-db: there is no backup of "%" to restore', p_owner USING ERRCODE = '02000'; END IF;
  SELECT i.schema_name INTO s FROM amberx_admin.install(p_owner) i;
  FOREACH t IN ARRAY ARRAY['amberx_settings', 'amberx_rows', 'amberx_docs', 'amberx_changes', 'amberx_files', 'amberx_file_grants'] LOOP
    CONTINUE WHEN NOT b.whole AND t IN ('amberx_files', 'amberx_file_grants');
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE user_id = $1', s, t) INTO n USING p_user;
    IF n > 0 AND t <> 'amberx_changes' THEN RAISE EXCEPTION 'amberx-db: "%" has data again; a backup is only restored into an empty schema', p_owner USING ERRCODE = '55000'; END IF;
    SELECT coalesce(jsonb_agg(e || jsonb_build_object('user_id', p_user)), '[]'::jsonb) INTO part FROM jsonb_array_elements(coalesce(b.data -> t, '[]'::jsonb)) e;
    EXECUTE format('INSERT INTO %I.%I SELECT * FROM jsonb_populate_recordset(NULL::%I.%I, $1) ON CONFLICT DO NOTHING', s, t, s, t) USING part;
  END LOOP;
  IF NOT b.whole THEN
    EXECUTE format('UPDATE %I.amberx_files SET state = meta ->> ''uninstalled'', trashed_at = NULL, meta = meta - ''uninstalled'' WHERE user_id = $1 AND meta ? ''uninstalled''', s) USING p_user;
  END IF;
  FOR t IN SELECT jsonb_object_keys(b.data -> 'tables') LOOP
    IF to_regclass(format('%I.%I', s, t)) IS NULL THEN RAISE EXCEPTION 'amberx-db: table "%" of "%" is in the backup and not in the schema; make its tables first', t, p_owner USING ERRCODE = '55000'; END IF;
    SELECT coalesce(jsonb_agg(e || jsonb_build_object('user_id', p_user)), '[]'::jsonb) INTO part FROM jsonb_array_elements(b.data -> 'tables' -> t) e;
    EXECUTE format('INSERT INTO %I.%I SELECT * FROM jsonb_populate_recordset(NULL::%I.%I, $1)', s, t, s, t) USING part;
  END LOOP;
  UPDATE amberx_admin.backups k SET restored_at = now() WHERE k.id = b.id;
  RETURN QUERY SELECT b.things, b.whole;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.expire() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE n integer;
BEGIN
  DELETE FROM amberx_admin.backups k WHERE k.keep_until < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF EXISTS (SELECT FROM amberx_admin.meta m WHERE m.key = 'moved_v1' AND (m.value ->> 'dropAfter')::timestamptz < now() AND m.value ->> 'dropped' IS NULL) THEN
    DROP SCHEMA IF EXISTS amberx_backup CASCADE;
    UPDATE amberx_admin.meta m SET value = m.value || jsonb_build_object('dropped', now()) WHERE m.key = 'moved_v1';
    n := n + 1;
  END IF;
  RETURN n;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.move_v1() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE t text; o text; s text; n bigint; m bigint; diff bigint; counts jsonb := '{}'::jsonb; old_tables text[] := '{}';
BEGIN
  IF EXISTS (SELECT FROM amberx_admin.meta WHERE key = 'moved_v1') THEN RETURN NULL; END IF;
  FOREACH t IN ARRAY ARRAY['amberx_settings', 'amberx_rows', 'amberx_docs'] LOOP
    IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = 'public' AND c.relname = t AND c.relkind = 'r') THEN old_tables := old_tables || t; END IF;
  END LOOP;
  IF cardinality(old_tables) = 0 THEN RETURN NULL; END IF;
  FOREACH t IN ARRAY old_tables LOOP
    EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', t);
    FOR o IN EXECUTE format('SELECT DISTINCT owner FROM public.%I ORDER BY 1', t) LOOP
      SELECT i.schema_name INTO s FROM amberx_admin.install(o) i;
      EXECUTE format('INSERT INTO %I.%I SELECT m.*, ''console''::text FROM public.%I m WHERE m.owner = $1', s, t, t) USING o;
      EXECUTE format('SELECT count(*) FROM (SELECT m.*, ''console''::text FROM public.%I m WHERE m.owner = $1 EXCEPT SELECT * FROM %I.%I) d', t, s, t) INTO diff USING o;
      EXECUTE format('SELECT count(*) FROM %I.%I', s, t) INTO m;
      EXECUTE format('SELECT count(*) FROM public.%I WHERE owner = $1', t) INTO n USING o;
      IF diff <> 0 OR n <> m THEN RAISE EXCEPTION 'amberx-db: the move of % for "%" does not match (% rows before, % after, % different); nothing was moved', t, o, n, m, diff; END IF;
    END LOOP;
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    counts := counts || jsonb_build_object(t, n);
  END LOOP;
  CREATE SCHEMA IF NOT EXISTS amberx_backup AUTHORIZATION amberx_installer;
  REVOKE ALL ON SCHEMA amberx_backup FROM PUBLIC;
  FOREACH t IN ARRAY old_tables || ARRAY['amberx_schema'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA amberx_backup', t);
      EXECUTE format('ALTER TABLE amberx_backup.%I OWNER TO amberx_installer', t);
      EXECUTE format('REVOKE ALL ON amberx_backup.%I FROM PUBLIC', t);
    END IF;
  END LOOP;
  INSERT INTO amberx_admin.meta (key, value) VALUES ('moved_v1', jsonb_build_object('at', now(), 'dropAfter', now() + interval '14 days', 'counts', counts));
  RETURN counts;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.fingerprint(p_user text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE o record; t text; n bigint; f text; total bigint := 0; lines text := ''; tables jsonb := '{}'::jsonb;
BEGIN
  FOR o IN SELECT w.owner, w.schema_name FROM amberx_admin.owners w ORDER BY w.owner LOOP
    FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped
      WHERE ns.nspname = o.schema_name AND c.relkind = 'r' ORDER BY 1 LOOP
      EXECUTE format('SELECT count(*), coalesce(md5(string_agg(d.h, '''' ORDER BY d.h)), '''') FROM (SELECT md5((to_jsonb(x) - ''user_id'')::text) AS h FROM %I.%I x WHERE x.user_id = ANY ($1)) d', o.schema_name, t) INTO n, f USING ARRAY[p_user];
      CONTINUE WHEN n = 0;
      tables := tables || jsonb_build_object(o.owner || ' ' || t, jsonb_build_object('rows', n, 'sum', f));
      total := total + n;
      lines := lines || o.owner || ' ' || t || ' ' || n || ' ' || f || chr(10);
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('user', p_user, 'rows', total, 'sum', md5(lines), 'tables', tables,
    'backups', (SELECT count(*) FROM amberx_admin.backups k WHERE k.user_id = p_user));
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.rekey(p_from text, p_to text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE o record; t text; has boolean; fk boolean; n bigint; left_over bigint; was text; now_is text; total bigint := 0; tables integer := 0; kept integer;
BEGIN
  FOR o IN SELECT w.owner, w.schema_name FROM amberx_admin.owners w ORDER BY w.id LOOP
    fk := false;
    FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped
      WHERE ns.nspname = o.schema_name AND c.relkind = 'r' ORDER BY 1 LOOP
      -- a table with nothing to hand over is not locked and not touched: run again, this changes and holds up nothing
      EXECUTE format('SELECT EXISTS (SELECT FROM %I.%I x WHERE x.user_id = $1)', o.schema_name, t) INTO has USING p_from;
      CONTINUE WHEN NOT has;
      EXECUTE format('LOCK TABLE %I.%I IN SHARE ROW EXCLUSIVE MODE', o.schema_name, t);
      IF t = 'amberx_file_grants' THEN
        EXECUTE format('ALTER TABLE %I.amberx_file_grants DROP CONSTRAINT IF EXISTS amberx_file_grants_file_fkey', o.schema_name);
        fk := true;
      END IF;
      EXECUTE format('SELECT count(*), coalesce(md5(string_agg(d.h, '''' ORDER BY d.h)), '''') FROM (SELECT md5((to_jsonb(x) - ''user_id'')::text) AS h FROM %I.%I x WHERE x.user_id = ANY ($1)) d', o.schema_name, t) INTO n, was USING ARRAY[p_from, p_to];
      BEGIN
        EXECUTE format('UPDATE %I.%I SET user_id = $2 WHERE user_id = $1', o.schema_name, t) USING p_from, p_to;
        GET DIAGNOSTICS n = ROW_COUNT;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'amberx-db: % of "%" has a row under both % and % with the same key, so the two were not put together; nothing was changed', t, o.owner, p_from, p_to USING ERRCODE = '23505';
      END;
      EXECUTE format('SELECT count(*), coalesce(md5(string_agg(d.h, '''' ORDER BY d.h)), '''') FROM (SELECT md5((to_jsonb(x) - ''user_id'')::text) AS h FROM %I.%I x WHERE x.user_id = ANY ($1)) d', o.schema_name, t) INTO left_over, now_is USING ARRAY[p_to];
      IF was <> now_is THEN RAISE EXCEPTION 'amberx-db: % of "%" does not read the same after the hand-over as before it; nothing was changed', t, o.owner; END IF;
      EXECUTE format('SELECT count(*) FROM %I.%I x WHERE x.user_id = $1', o.schema_name, t) INTO left_over USING p_from;
      IF left_over <> 0 THEN RAISE EXCEPTION 'amberx-db: % row(s) of % of "%" stayed behind; nothing was changed', left_over, t, o.owner; END IF;
      total := total + n;
      tables := tables + 1;
    END LOOP;
    IF fk THEN
      EXECUTE format('ALTER TABLE %I.amberx_file_grants ADD CONSTRAINT amberx_file_grants_file_fkey FOREIGN KEY (user_id, file) REFERENCES %I.amberx_files (user_id, id) ON DELETE CASCADE', o.schema_name, o.schema_name);
    END IF;
  END LOOP;
  UPDATE amberx_admin.backups k SET user_id = p_to WHERE k.user_id = p_from;
  GET DIAGNOSTICS kept = ROW_COUNT;
  RETURN jsonb_build_object('rows', total, 'tables', tables, 'backups', kept);
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.own(p_account text DEFAULT NULL, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE was jsonb; account text; login text; o record; moved jsonb; print jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owner'));
  SELECT m.value INTO was FROM amberx_admin.meta m WHERE m.key = 'owner';
  account := coalesce(was ->> 'account', p_account, gen_random_uuid()::text);
  IF was IS NOT NULL AND p_account IS NOT NULL AND p_account <> account THEN
    RAISE EXCEPTION 'amberx-db: everything here already belongs to the owner account %, and is not handed to another (the way back is amberx_admin.disown())', account USING ERRCODE = '55000';
  END IF;
  IF account !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' OR account = 'console' THEN
    RAISE EXCEPTION 'amberx-db: "%" is not an account id', account USING ERRCODE = '22023';
  END IF;
  SELECT value #>> '{}' INTO STRICT login FROM amberx_admin.meta WHERE key = 'login';
  IF NOT p_force AND EXISTS (SELECT FROM pg_stat_activity a WHERE a.datname = current_database() AND a.usename = login AND a.pid <> pg_backend_pid()) THEN
    RAISE EXCEPTION 'amberx-db: the console is connected to this database; stop it first, so nothing is read or saved in the middle of the hand-over' USING ERRCODE = '55006';
  END IF;
  IF was IS NULL AND (amberx_admin.fingerprint(account) ->> 'rows')::bigint > 0 THEN
    RAISE EXCEPTION 'amberx-db: the account % already has rows of its own; the owner account is one that has none', account USING ERRCODE = '55000';
  END IF;
  moved := amberx_admin.rekey('console', account);
  IF was IS NULL THEN
    print := amberx_admin.fingerprint(account);
    INSERT INTO amberx_admin.meta (key, value) VALUES ('owner', jsonb_build_object('account', account, 'at', now(), 'rows', print -> 'rows', 'sum', print -> 'sum', 'tables', moved -> 'tables', 'backups', moved -> 'backups'));
    FOR o IN SELECT w.schema_name, w.role_name FROM amberx_admin.owners w LOOP
      PERFORM amberx_admin.make_do(o.schema_name, o.role_name);
    END LOOP;
  ELSIF (moved ->> 'rows')::bigint > 0 THEN
    UPDATE amberx_admin.meta m SET value = m.value || jsonb_build_object('swept', coalesce((m.value ->> 'swept')::bigint, 0) + (moved ->> 'rows')::bigint, 'sweptAt', now()) WHERE m.key = 'owner';
  END IF;
  RETURN jsonb_build_object('account', account, 'already', was IS NOT NULL) || moved;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.disown(p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE was jsonb; login text; o record; moved jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owner'));
  SELECT m.value INTO was FROM amberx_admin.meta m WHERE m.key = 'owner';
  IF was IS NULL THEN RETURN NULL; END IF;
  SELECT value #>> '{}' INTO STRICT login FROM amberx_admin.meta WHERE key = 'login';
  IF NOT p_force AND EXISTS (SELECT FROM pg_stat_activity a WHERE a.datname = current_database() AND a.usename = login AND a.pid <> pg_backend_pid()) THEN
    RAISE EXCEPTION 'amberx-db: the console is connected to this database; stop it first, so nothing is read or saved in the middle of the hand-over' USING ERRCODE = '55006';
  END IF;
  moved := amberx_admin.rekey(was ->> 'account', 'console');
  DELETE FROM amberx_admin.meta m WHERE m.key = 'owner';
  FOR o IN SELECT w.schema_name, w.role_name FROM amberx_admin.owners w LOOP
    PERFORM amberx_admin.make_do(o.schema_name, o.role_name);
  END LOOP;
  RETURN jsonb_build_object('account', was ->> 'account') || moved;
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.unwall() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE login text; t text; o record; n bigint; m bigint := 0; others bigint := 0; cols text; counts jsonb := '{}'::jsonb;
BEGIN
  SELECT value #>> '{}' INTO STRICT login FROM amberx_admin.meta WHERE key = 'login';
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  PERFORM amberx_admin.disown(true);
  DROP VIEW IF EXISTS public.amberx_settings, public.amberx_rows, public.amberx_docs;
  CREATE TABLE public.amberx_schema (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE TABLE public.amberx_settings (owner TEXT NOT NULL, key TEXT NOT NULL, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, key));
  CREATE TABLE public.amberx_rows (owner TEXT NOT NULL, tbl TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, tbl, id));
  CREATE TABLE public.amberx_docs (owner TEXT NOT NULL, name TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, name));
  INSERT INTO public.amberx_schema (version) VALUES (1);
  FOREACH t IN ARRAY ARRAY['amberx_settings', 'amberx_rows', 'amberx_docs'] LOOP
    m := 0;
    cols := CASE t WHEN 'amberx_settings' THEN 'owner, key, value, updated_at' WHEN 'amberx_rows' THEN 'owner, tbl, id, data, updated_at' ELSE 'owner, name, data, updated_at' END;
    FOR o IN SELECT w.schema_name FROM amberx_admin.owners w ORDER BY w.id LOOP
      EXECUTE format('INSERT INTO public.%I SELECT %s FROM %I.%I WHERE user_id = ''console''', t, cols, o.schema_name, t);
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE user_id = ''console''', o.schema_name, t) INTO n;
      m := m + n;
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE user_id <> ''console''', o.schema_name, t) INTO n;
      others := others + n;
    END LOOP;
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    IF n <> m THEN RAISE EXCEPTION 'amberx-db: taking the walls down does not match for % (% rows in the schemas, % after); nothing was changed', t, m, n; END IF;
    counts := counts || jsonb_build_object(t, n);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['amberx_schema', 'amberx_settings', 'amberx_rows', 'amberx_docs'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO %I', t, login);
  END LOOP;
  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', login);
  FOR o IN SELECT w.owner FROM amberx_admin.owners w ORDER BY w.id LOOP
    PERFORM amberx_admin.drop_owner(o.owner);
  END LOOP;
  DROP SCHEMA IF EXISTS amberx_backup CASCADE;
  DELETE FROM amberx_admin.meta WHERE key = 'moved_v1';
  UPDATE amberx_admin.meta SET value = to_jsonb(1), at = now() WHERE key = 'version';
  RETURN counts || jsonb_build_object('otherUsers', others);
END $fn$;

CREATE OR REPLACE FUNCTION amberx_admin.unuser() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE o record; t record; i record; u text; q text; redo text[]; tables integer := 0; others integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('amberx_admin.owners'));
  PERFORM amberx_admin.disown(true);
  FOR o IN SELECT w.owner, w.schema_name FROM amberx_admin.owners w ORDER BY w.id LOOP
    FOR u IN SELECT x FROM amberx_admin.users(o.owner) x WHERE x <> 'console' LOOP
      others := others + amberx_admin.take(o.owner, o.schema_name, u, true);
    END LOOP;
    EXECUTE format('DROP FUNCTION IF EXISTS %I.amberx_do(text, text, text, text, text, text)', o.schema_name);
    EXECUTE format('ALTER TABLE IF EXISTS %I.amberx_file_grants DROP CONSTRAINT IF EXISTS amberx_file_grants_file_fkey', o.schema_name);
    FOR t IN SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped
      WHERE ns.nspname = o.schema_name AND c.relkind = 'r' ORDER BY c.relname LOOP
      redo := '{}';
      FOR i IN SELECT ic.relname AS name, x.indisprimary, x.indisunique, c.conname,
          (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.n) FROM unnest(x.indkey::smallint[]) WITH ORDINALITY AS k(attnum, n) JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum WHERE a.attname <> 'user_id') AS cols
        FROM pg_index x JOIN pg_class ic ON ic.oid = x.indexrelid LEFT JOIN pg_constraint c ON c.conindid = x.indexrelid AND c.conrelid = t.oid AND c.contype IN ('p', 'u')
        WHERE x.indrelid = t.oid ORDER BY 1 LOOP
        CONTINUE WHEN i.cols IS NULL;
        redo := array_append(redo, CASE WHEN i.conname IS NOT NULL
          THEN format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s (%s)', o.schema_name, t.relname, i.conname, CASE WHEN i.indisprimary THEN 'PRIMARY KEY' ELSE 'UNIQUE' END, i.cols)
          ELSE format('CREATE %s INDEX %I ON %I.%I (%s)', CASE WHEN i.indisunique THEN 'UNIQUE' ELSE '' END, i.name, o.schema_name, t.relname, i.cols) END);
      END LOOP;
      EXECUTE format('DROP POLICY IF EXISTS amberx_user ON %I.%I', o.schema_name, t.relname);
      EXECUTE format('DROP POLICY IF EXISTS amberx_installer ON %I.%I', o.schema_name, t.relname);
      EXECUTE format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY', o.schema_name, t.relname);
      EXECUTE format('ALTER TABLE %I.%I DROP COLUMN user_id CASCADE', o.schema_name, t.relname);
      FOREACH q IN ARRAY redo LOOP EXECUTE q; END LOOP;
      tables := tables + 1;
    END LOOP;
    IF to_regclass(format('%I.amberx_file_grants', o.schema_name)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.amberx_file_grants ADD CONSTRAINT amberx_file_grants_file_fkey FOREIGN KEY (file) REFERENCES %I.amberx_files (id) ON DELETE CASCADE', o.schema_name, o.schema_name);
    END IF;
  END LOOP;
  UPDATE amberx_admin.backups SET owner = owner || ' user ' || user_id WHERE user_id <> 'console' AND owner NOT LIKE '% user %';
  DROP FUNCTION IF EXISTS amberx_admin.run(text, text, boolean, text, text, text, text, text);
  DROP FUNCTION IF EXISTS amberx_admin.uninstall(text, text);
  DROP FUNCTION IF EXISTS amberx_admin.restore(text, text);
  UPDATE amberx_admin.meta SET value = to_jsonb(3), at = now() WHERE key = 'version';
  RETURN jsonb_build_object('tables', tables, 'otherUsers', others);
END $fn$;

DO $boot$
DECLARE login text := current_setting('amberx.login'); f text; o record;
BEGIN
  INSERT INTO amberx_admin.meta (key, value) VALUES ('login', to_jsonb(login)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now();
  INSERT INTO amberx_admin.meta (key, value) VALUES ('version', to_jsonb(5)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now();
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'amberx_admin' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  EXECUTE format('GRANT USAGE ON SCHEMA amberx_admin TO %I', login);
  EXECUTE format('GRANT EXECUTE ON FUNCTION amberx_admin.ready(), amberx_admin.console_user(), amberx_admin.owned(), amberx_admin.lookup(text), amberx_admin.install(text), amberx_admin.uninstall(text, text), amberx_admin.restore(text, text), amberx_admin.expire(), amberx_admin.statement(text), amberx_admin.installed(), amberx_admin.users(text), amberx_admin.unwalled(), amberx_admin.run(text, text, boolean, text, text, text, text, text) TO %I', login);
  FOR o IN SELECT schema_name, role_name FROM amberx_admin.owners LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', o.role_name, login);
    EXECUTE format('GRANT %I TO amberx_installer WITH INHERIT TRUE, SET TRUE', o.role_name);
    PERFORM amberx_admin.make_files(o.schema_name, o.role_name);
    PERFORM amberx_admin.make_walls(o.schema_name);
    PERFORM amberx_admin.make_do(o.schema_name, o.role_name);
  END LOOP;
END $boot$;

RESET ROLE;
SELECT amberx_admin.move_v1();
SET LOCAL ROLE amberx_installer;

DO $boot$
DECLARE t text; cols text;
BEGIN
  FOREACH t IN ARRAY ARRAY['amberx_settings', 'amberx_rows', 'amberx_docs'] LOOP
    cols := CASE t WHEN 'amberx_settings' THEN 'j ->> ''key'' AS key, j -> ''value'' AS value' WHEN 'amberx_rows' THEN 'j ->> ''tbl'' AS tbl, j ->> ''id'' AS id, j -> ''data'' AS data' ELSE 'j ->> ''name'' AS name, j -> ''data'' AS data' END;
    EXECUTE format('CREATE OR REPLACE VIEW public.%I AS SELECT j ->> ''owner'' AS owner, %s, (j ->> ''updated_at'')::timestamptz AS updated_at FROM amberx_admin.everything(%L) AS j', t, cols, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    EXECUTE format('CREATE OR REPLACE TRIGGER amberx_route INSTEAD OF INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION amberx_admin.route()', t);
  END LOOP;
END $boot$;

RESET ROLE;
COMMIT;`;
/** The stores' statements as the installer keeps them: the same text, each table named in the owner's schema (%1$I). */
const STATEMENT_ROWS = Object.entries(AMBERX_SQL).map(([name, text]) => {
  const body = text.replace(/ (amberx_(?:settings|rows|docs|changes|migrations|file_grants|files))\b/g, ' %1$$I.$1');
  if (!/^[A-Za-z]+$/.test(name) || /['%]|\$q\$/.test(text) || !body.includes('%1$I.')) throw new Error(`amberx-db: statement ${name} cannot be kept by the installer`);
  return `INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('${name}', $q$${body}$q$, ${/^SELECT\b/.test(text) ? 'true' : 'false'});`;
}).join('\n');
const BOOTSTRAP = BOOTSTRAP_TEXT.replace('/*STATEMENTS*/', () => STATEMENT_ROWS);
if (!BOOTSTRAP.includes(`to_jsonb(${DB_SCHEMA_VERSION})`) || !BOOTSTRAP.includes(`interval '${DB_BACKUP_DAYS} days'`) || !BOOTSTRAP.includes(`length(p_owner) > ${DB_OWNER_MAX}`)) throw new Error('amberx-db: the bootstrap and its constants differ');

/** The set-up, as the statements a client sends (one, here: it is a single transaction). */
export const AMBERX_DB_SCHEMA: readonly string[] = Object.freeze([BOOTSTRAP]);
const LOGIN_MARK = ":'login'";
const LOGIN_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** The text of `amberx-db-schema.sql`. The test fails when the file and this differ. */
export function schemaSql(): string {
  return [
    `-- ${DB_FRAME}: a schema and a role for every app, every plugin and the shell (Postgres on axHub).`,
    '-- Generated from the bootstrap in amberx-db.ts; change it there. Run by the installer as a Postgres admin:',
    `--   psql -X --set ON_ERROR_STOP=1 -v login=<the console's login role> -d <database> -f ${DB_SCHEMA_FILE}`,
    '-- One transaction, safe to run again. It also moves the three shared tables of the first version into the',
    `-- schemas (counts and contents compared; the old tables are kept ${DB_BACKUP_DAYS} days in ${DB_ADMIN.backup}).`,
    '',
    BOOTSTRAP,
    '',
  ].join('\n');
}

/** The same set-up for a client that is not psql: the login role is checked and written in. */
export function bootstrapSql(login: string): string {
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) throw new AmberxDbError('invalid', `"${String(login)}" is not a login role`);
  return BOOTSTRAP.replace(LOGIN_MARK, `'${login}'`);
}

/** Every statement of the wall itself: the installer's functions the login may call, and the end of a transaction. */
export const AMBERX_WALL_SQL = Object.freeze({
  ready: `SELECT ${DB_ADMIN.schema}.ready() AS version`,
  expire: `SELECT ${DB_ADMIN.schema}.expire() AS gone`,
  lookup: `SELECT schema_name, role_name FROM ${DB_ADMIN.schema}.lookup($1)`,
  install: `SELECT schema_name, role_name FROM ${DB_ADMIN.schema}.install($1)`,
  /** the user id the console's rows carry in this database: the owner's account id once they were handed to it (`amberx_admin.own()`), the console's own until then */
  console: `SELECT ${DB_ADMIN.schema}.console_user() AS id`,
  /** the owner account everything the console has was handed to, and when; no row = not handed over */
  owned: `SELECT ${DB_ADMIN.schema}.owned() AS owner`,
  /** every owner that has a schema */
  installed: `SELECT owner FROM ${DB_ADMIN.schema}.installed() AS owner`,
  /**
   * One of the stores' statements (`AMBERX_SQL`, by name) for an owner this process has not seen a schema of yet:
   * Postgres looks the owner up, takes its role for that statement only and gives it back with it. $1 owner, $2 the
   * statement's name, $3 whether an owner with no schema gets one (a save) or simply has nothing (a read), $4 the
   * user it is asked for, $5… the statement's own parameters. An owner with a schema is asked through its own function instead (`wallCall`).
   */
  run: `SELECT j FROM ${DB_ADMIN.schema}.run($1, $2, $3, $4, $5, $6, $7, $8) AS j`,
  /** $1 owner, $2 the user whose rows go. The schema itself goes only with the console's, and only when nobody else has rows in it. */
  uninstall: `SELECT things, dropped FROM ${DB_ADMIN.schema}.uninstall($1, $2)`,
  /** $1 owner, $2 the user whose last backup comes back */
  restore: `SELECT things, whole FROM ${DB_ADMIN.schema}.restore($1, $2)`,
  /** every user that has a row in an owner's schema: for the server's own housekeeping, which then asks user by user */
  users: `SELECT user_id FROM ${DB_ADMIN.schema}.users($1) AS user_id`,
  /** every table of every owner that is not walled by user (no user id, row level security not forced, a key without the user id): none, or the host does not start */
  unwalled: `SELECT name FROM ${DB_ADMIN.schema}.unwalled() AS name`,
  /** ends the transaction and with it the role */
  commit: 'COMMIT',
  /** the same after a statement failed: nothing of that transaction stays */
  rollback: 'ROLLBACK',
} as const);

const SCHEMA_RE = /^ax_[a-z0-9_$]{1,60}$/;

/**
 * One of the stores' statements (`AMBERX_SQL`, by name: $1, the user it is asked for: $2, then its own parameters) in
 * an owner's schema, through the function the installer made there. The function tells Postgres who is asking for
 * that call only, and row level security (forced on every table) shows and takes only that user's rows. The function belongs to the schema's role and runs as it, for that call
 * only: Postgres itself takes the role and gives it back, so nothing of it stays on the connection.
 */
export function wallCall(schema: string): string {
  if (!SCHEMA_RE.test(schema)) throw new AmberxDbError('invalid', 'not a schema of the wall');
  return `SELECT j FROM "${schema}".amberx_do($1, $2, $3, $4, $5, $6) AS j`;
}
const ROLE_RE = /^axr_[0-9]{1,10}_[0-9]{1,18}$/;

/** How every transaction for an owner starts: who is asking, the owner's role and schema, for this transaction only. */
export function wallOpen(schema: string, role: string, user: string): string {
  if (!SCHEMA_RE.test(schema) || !ROLE_RE.test(role)) throw new AmberxDbError('invalid', 'not a schema and a role of the wall');
  if (typeof user !== 'string' || !DB_USER_RE.test(user)) throw new AmberxDbError('refused', 'nobody is asking, so there is nothing to read or save');
  return `BEGIN; SET LOCAL ${DB_USER_SETTING} = '${user}'; SET LOCAL ROLE "${role}"; SET LOCAL search_path = "${schema}"`;
}

/* ================================================================== types */

type Rows = Array<Record<string, unknown>>;
type SqlAnswer = Promise<{ rows?: Rows } | null | undefined>;

/** One connection out of the pool, held for one transaction (`release(true)` throws it away instead of reusing it). */
export interface AmberxSqlClient {
  query(text: string, params?: unknown[]): SqlAnswer;
  release(broken?: unknown): void;
}

/** What the host hands in: a Postgres pool (`query(text, params)` answering `{ rows }`, and `connect()`). */
export interface AmberxSql {
  query(text: string, params?: unknown[]): SqlAnswer;
  connect?(): Promise<AmberxSqlClient>;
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

/** Who may read or change one setting an owner offers: other owners by name, or '*' for any. Nothing by default. */
export interface DbOfferedSetting {
  read?: readonly string[] | '*';
  write?: readonly string[] | '*';
  /** every value somebody else wants to save is checked by the owner first; a setting with `write` must have one */
  check?: (value: unknown, by: string) => boolean;
}
export interface DbOffer { settings: Record<string, DbOfferedSetting> }

/** Another owner's settings, through what that owner offers and nothing else. */
export interface DbShared {
  get(key: string, fallback?: unknown): Promise<unknown>;
  /** checked by the owner, saved, and logged with who changed it */
  set(key: string, value: unknown): Promise<void>;
  /** what this asker may read and change */
  offered(): { read: string[]; write: string[] };
}

export interface DbChange { id: number; at: string; by: string; key: string; old: unknown; new: unknown }

export const DB_COLUMN_TYPES = Object.freeze(['text', 'integer', 'bigint', 'boolean', 'jsonb', 'timestamptz', 'date', 'numeric', 'double precision', 'uuid'] as const);
export type DbColumnType = (typeof DB_COLUMN_TYPES)[number];
export interface DbColumn { name: string; type: DbColumnType; notNull?: boolean; default?: number | boolean | 'now' }
export interface DbTableSpec { name: string; columns: DbColumn[]; primaryKey?: string[] }
export interface DbIndexSpec { table: string; columns: string[]; unique?: boolean }
/** One numbered step of an owner's real tables: new tables, then new columns, then new indexes. Never edited later. */
export interface DbMigration { version: number; tables?: DbTableSpec[]; columns?: Array<DbColumn & { table: string }>; indexes?: DbIndexSpec[] }

/** The statements of the file records (amberx-files@1 is the only caller). */
export type FileSql = 'filePut' | 'fileGet' | 'filesAll' | 'fileDelete' | 'fileUsage' | 'grantPut' | 'grantGet' | 'grantDelete' | 'grantsOf';

/** What a hook of `db.after` is told besides the owner: whose rows went or came back, and whether the whole schema did. */
export interface DbAfterInfo { user: string; whole: boolean }

export interface AmberxDb {
  readonly frame: typeof DB_FRAME;
  /**
   * The user id everything here is read and saved for: who is asking now (the host says, from the hub's signed
   * answer), or the one `db.for(user)` was made with. Throws `refused` when nobody is.
   */
  user(): string;
  /** the same database for one named user id, whoever is asking: for the server's own work on a person's behalf */
  for(user: string): AmberxDb;
  /**
   * Every user id that has a row in an owner's schema (the server's housekeeping asks user by user). What the
   * console and the owner have is named `DB_CONSOLE_USER` here, whatever id those rows carry in Postgres.
   */
  users(owner: string): Promise<string[]>;
  /**
   * The owner account everything the console has was handed to (`amberx_admin.own()`, run by the installer's
   * `deploy/devconsole-own.mjs`): its account id, when, and how many rows went. null = not handed over: the rows
   * still carry the console's own id.
   */
  ownerAccount(): Promise<{ account: string; at: string; rows: number } | null>;
  /** the file records of an owner, in its own schema (amberx-files@1) */
  readonly files: { read(owner: string, name: FileSql, params?: unknown[]): Promise<Array<Record<string, unknown>>>; write(owner: string, name: FileSql, params?: unknown[]): Promise<void> };
  /** check the database was set up by the installer, and drop the backups whose time is over (safe to run again) */
  migrate(): Promise<void>;
  settings(owner: string): DbSettings;
  table(owner: string, table: string): DbTable;
  store(owner: string): DbStore;
  /** everything an owner has saved, as paths */
  keys(owner: string): Promise<string[]>;
  /** make the owner's schema and role, and the real tables it declares; answers the migrations made now */
  install(owner: string, opts?: { migrations?: DbMigration[] }): Promise<{ schema: string; applied: number[] }>;
  /**
   * Remove what the asking user saved under this owner, after a backup; answers how many things went. Nobody else's
   * rows are touched. The schema and its role go too only when it is the console's own uninstall and no other user
   * has anything in it.
   */
  uninstall(owner: string): Promise<number>;
  /** put back what the asking user's last uninstall of this owner removed; answers how many things came back */
  restore(owner: string, opts?: { migrations?: DbMigration[] }): Promise<number>;
  /** the same as `uninstall` (the name the first version had) */
  purge(owner: string): Promise<number>;
  /** one SELECT, INSERT, UPDATE or DELETE under the owner's role, in the owner's schema: its real tables */
  run(owner: string, text: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  /** say which settings of this owner others may read and change (replaces what it offered before) */
  offer(owner: string, offer: DbOffer | null): void;
  /** `owner`'s settings as `asker` may see them */
  shared(asker: string, owner: string): DbShared;
  /** who changed which offered setting of this owner, newest first */
  changes(owner: string): Promise<DbChange[]>;
  /** every owner that has a schema */
  owners(): Promise<string[]>;
  /**
   * What else leaves and comes back with an owner (amberx-files@1: its files). Called after a user's rows were
   * backed up and removed, or restored, with whose they were and whether the whole schema went or came back; one
   * that fails does not undo that (the file store's sweep finishes it).
   */
  after(what: 'uninstall' | 'restore', fn: (owner: string, info: DbAfterInfo) => unknown): () => void;
}

export class AmberxDbError extends Error {
  code: DbCode;
  /** Postgres's own five-letter code when it refused (42501 is "permission denied") */
  sqlState?: string;
  constructor(code: DbCode, message: string, sqlState?: string) { super(message); this.name = 'AmberxDbError'; this.code = code; if (sqlState) this.sqlState = sqlState; }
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

/** The schema an owner's data lives in. Pure; the installer's `schema_for` makes the same name. */
export function ownerSchema(ownerIn: string): string {
  const owner = ownerOf(ownerIn);
  if (owner.length > DB_OWNER_MAX) return invalid(`"${owner}" is too long to have a schema of its own (${DB_OWNER_MAX} characters at most)`);
  return `${DB_ADMIN.schemaPrefix}${owner.replace(/\//g, '$').replace(/-/g, '_')}`;
}

/* ------------------------------------------------------------------ real tables an owner declares */

const IDENT_RE = /^[a-z][a-z0-9_]{0,47}$/;
const identOf = (what: string, name: unknown): string => (typeof name === 'string' && IDENT_RE.test(name) && !name.startsWith('amberx_') ? name : invalid(`${what} "${String(name)}" must be lower case letters, digits and _ (and not start with amberx_)`));
const USER_COLUMN_SQL = `"${DB_USER_COLUMN}" TEXT NOT NULL DEFAULT current_setting('${DB_USER_SETTING}', true) CHECK ("${DB_USER_COLUMN}" ~ '${DB_USER_RE.source}')`;
const USER_IS_ASKING = `"${DB_USER_COLUMN}" = current_setting('${DB_USER_SETTING}', true)`;
const columnSql = (c: DbColumn): string => {
  const name = identOf('column', c?.name);
  if (name === DB_USER_COLUMN) invalid(`every table gets its "${DB_USER_COLUMN}" column by itself; a migration does not name it`);
  if (!(DB_COLUMN_TYPES as readonly string[]).includes(c.type)) invalid(`column "${name}" has a type that is not one of: ${DB_COLUMN_TYPES.join(', ')}`);
  let dflt = '';
  if (c.default !== undefined) {
    if (c.default === 'now' && (c.type === 'timestamptz' || c.type === 'date')) dflt = ' DEFAULT now()';
    else if (typeof c.default === 'boolean' && c.type === 'boolean') dflt = ` DEFAULT ${c.default ? 'true' : 'false'}`;
    else if (typeof c.default === 'number' && Number.isFinite(c.default) && ['integer', 'bigint', 'numeric', 'double precision'].includes(c.type)) dflt = ` DEFAULT ${String(c.default)}`;
    else invalid(`column "${name}" has a default that does not fit its type`);
  }
  return `"${name}" ${c.type.toUpperCase()}${c.notNull ? ' NOT NULL' : ''}${dflt}`;
};
const list = <T>(what: string, v: T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : invalid(`${what} must be a list`));

/**
 * The statements of one migration, every name checked. Every table gets the user id column (filled by Postgres from
 * who is asking), the user id first in its key and in every index, and row level security forced on with the one
 * rule that a row is its user's: the owner's own statements never name the user and never see another's rows. Pure.
 */
export function migrationSql(m: DbMigration): string[] {
  if (!isObj(m) || !Number.isInteger(m.version) || m.version < 1 || m.version > 100000) invalid('a migration has a version: 1, 2, 3…');
  const out: string[] = [];
  for (const t of list('tables', m.tables)) {
    const name = identOf('table', t?.name);
    const cols = list('columns', t.columns);
    if (!cols.length) invalid(`table "${name}" has no columns`);
    const names = cols.map((c) => c.name);
    if (new Set(names).size !== names.length) invalid(`table "${name}" names a column twice`);
    const pk = list('primaryKey', t.primaryKey).map((c) => (names.includes(c) ? `"${identOf('column', c)}"` : invalid(`table "${name}" has no column "${String(c)}" for its key`)));
    out.push(`CREATE TABLE "${name}" (${[...cols.map(columnSql), USER_COLUMN_SQL, ...(pk.length ? [`PRIMARY KEY ("${DB_USER_COLUMN}", ${pk.join(', ')})`] : [])].join(', ')})`);
    if (!pk.length) out.push(`CREATE INDEX "${`${name}_${DB_USER_COLUMN}_idx`.slice(0, 60)}" ON "${name}" ("${DB_USER_COLUMN}")`);
    out.push(`ALTER TABLE "${name}" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY`);
    out.push(`CREATE POLICY amberx_user ON "${name}" USING (${USER_IS_ASKING}) WITH CHECK (${USER_IS_ASKING})`);
    out.push(`CREATE POLICY amberx_installer ON "${name}" TO ${DB_ADMIN.role} USING (true) WITH CHECK (true)`);
  }
  for (const c of list('columns', m.columns)) out.push(`ALTER TABLE "${identOf('table', c?.table)}" ADD COLUMN ${columnSql(c)}`);
  for (const i of list('indexes', m.indexes)) {
    const table = identOf('table', i?.table);
    const cols = list('columns', i.columns).map((c) => identOf('column', c)).filter((c) => c !== DB_USER_COLUMN);
    if (!cols.length) invalid(`an index on "${table}" names no column`);
    const name = `${table}_${cols.join('_')}_idx`.slice(0, 60);
    out.push(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX "${name}" ON "${table}" (${[DB_USER_COLUMN, ...cols].map((c) => `"${c}"`).join(', ')})`);
  }
  if (!out.length) invalid(`migration ${m.version} changes nothing`);
  return out;
}

/** Migrations in order, numbered 1, 2, 3… with none missing. Pure. */
function planOf(migrations: DbMigration[] | undefined): Array<{ version: number; sql: string[] }> {
  const plan = list('migrations', migrations).map((m) => ({ version: m?.version, sql: migrationSql(m) })).sort((a, b) => a.version - b.version);
  plan.forEach((m, i) => { if (m.version !== i + 1) invalid(`migrations are numbered 1, 2, 3… with none missing (${m.version} is where ${i + 1} belongs)`); });
  return plan;
}

const RUN_RE = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/i;

/* ================================================================== the database */

interface Names { schema: string; role: string }
type Stmt = [text: string, params?: unknown[]];

export function createAmberxDb(o: {
  sql: AmberxSql;
  /**
   * Who is asking right now: a user id (an account id of amberx-accounts@1, or `DB_CONSOLE_USER` for the console's
   * own work and the owner's). The host answers it from the hub's signed answer for the request it is serving;
   * null = nobody, and then nothing is read or saved. Not handed in at all (a host without accounts, a test):
   * everything is the console's.
   */
  user?: () => string | null | undefined;
}): AmberxDb {
  const sql = o?.sql;
  if (!sql || typeof sql.query !== 'function') throw new AmberxDbError('not_available', 'Postgres on axHub is not available here');
  /** a connection of its own, for the few things that are a transaction of several statements */
  const connect = (): Promise<AmberxSqlClient> => {
    if (typeof sql.connect !== 'function') throw new AmberxDbError('not_available', 'Postgres on axHub was handed in without connect(): real tables and raw statements run in a transaction on one connection');
    return sql.connect();
  };

  const failed = (e: unknown): AmberxDbError => {
    if (e instanceof AmberxDbError) return e;
    const state = typeof (e as { code?: unknown })?.code === 'string' ? String((e as { code: string }).code) : undefined;
    return new AmberxDbError('failed', `Postgres on axHub did not take it: ${e instanceof Error ? e.message : String(e)}`, state);
  };
  /** the installer's functions: asked as the login itself, which may call them and nothing else */
  const admin = async (text: string, params: unknown[] = []): Promise<Rows> => {
    try {
      const r = await sql.query(text, params);
      return Array.isArray(r?.rows) ? r.rows : [];
    } catch (e) { throw failed(e); }
  };
  const first = (rows: Rows, col: string, fallback: unknown) => (rows.length && rows[0]![col] !== undefined && rows[0]![col] !== null ? rows[0]![col] : fallback);

  /** owner → its schema and role, as the installer answered them; only what exists is remembered */
  const known = new Map<string, Names>();
  const offers = new Map<string, DbOffer>();

  const namesOf = async (owner: string, make: boolean): Promise<Names | null> => {
    const hit = known.get(owner);
    if (hit) return hit;
    const schema = ownerSchema(owner);
    const rows = await admin(make ? AMBERX_WALL_SQL.install : AMBERX_WALL_SQL.lookup, [owner]);
    if (!rows.length) return null;
    const names = { schema: String(rows[0]!.schema_name), role: String(rows[0]!.role_name) };
    if (names.schema !== schema || !ROLE_RE.test(names.role)) throw new AmberxDbError('failed', `Postgres on axHub answered a schema or role for "${owner}" that is not its own`);
    known.set(owner, names);
    return names;
  };

  type StoreSql = keyof typeof AMBERX_SQL;
  /** the owners this process knows have a schema, asked once (and again every so often: an admin may add one) */
  let fast: Set<string> | null = null;
  let asked = 0;
  let asking: Promise<void> | null = null;
  /**
   * The user id the console's rows carry in this database. Once everything was handed to the owner's own account
   * (`amberx_admin.own()`) it is that account's id; `DB_CONSOLE_USER` stays the name everything above this file
   * uses for it. The stores' statements are told the name and Postgres reads it as the account; a transaction of raw
   * statements has to be opened with the id itself, so it is asked here, with the owners, and again every minute.
   */
  let consoleId: string = DB_CONSOLE_USER;
  const learn = (rows: Rows): void => { const id = first(rows, 'id', DB_CONSOLE_USER); consoleId = typeof id === 'string' && DB_USER_RE.test(id) ? id : DB_CONSOLE_USER; };
  const refresh = (): Promise<void> => {
    asking ??= Promise.all([admin(AMBERX_WALL_SQL.installed), admin(AMBERX_WALL_SQL.console)]).then(([rows, id]) => { fast = new Set(rows.map((r) => String(r.owner))); learn(id); asked = Date.now(); }).finally(() => { asking = null; });
    return asking;
  };
  /** a user id as Postgres has it on the rows, and as everything above this file names it */
  const stored = (user: string): string => (user === DB_CONSOLE_USER ? consoleId : user);
  const named = (user: string): string => (user === consoleId ? DB_CONSOLE_USER : user);
  const GONE = new Set(['3F000', '42883', '42501']);
  const hooks = { uninstall: new Set<(owner: string, info: DbAfterInfo) => unknown>(), restore: new Set<(owner: string, info: DbAfterInfo) => unknown>() };
  const after = (what: 'uninstall' | 'restore', fn: (owner: string, info: DbAfterInfo) => unknown): (() => void) => {
    if ((what !== 'uninstall' && what !== 'restore') || typeof fn !== 'function') invalid('after("uninstall" | "restore", fn)');
    hooks[what].add(fn);
    return () => { hooks[what].delete(fn); };
  };
  const told = async (what: 'uninstall' | 'restore', owner: string, info: DbAfterInfo): Promise<void> => {
    for (const fn of [...hooks[what]]) { try { await fn(owner, info); } catch { /* the schema is already gone or back; the file store's sweep finishes what this could not */ } }
  };

  const userOf = (user: unknown): string => {
    if (typeof user !== 'string' || !DB_USER_RE.test(user)) throw new AmberxDbError('refused', 'nobody is asking, so there is nothing to read or save (every row belongs to a user)');
    return user;
  };

  /** The database as one user sees it: `who` answers the user id of every call, when the call is made. */
  const build = (who: () => string): AmberxDb => {
  /**
   * Raw statements and the migrations of an owner's real tables: a connection of its own, the owner's role and schema
   * for this transaction, the statements, and the end of the transaction (a rollback when anything failed), before
   * the connection goes back to the pool.
   * Answers null (and sends nothing) for an owner that has no schema when `make` is false.
   */
  const under = async (owner: string, make: boolean, stmts: Stmt[]): Promise<Rows[] | null> => {
    const asked_ = who();
    if (fast === null) await refresh();
    else if (Date.now() - asked > 60_000) void refresh().catch(() => {});
    const names = await namesOf(owner, make);
    if (!names) return null;
    const open = wallOpen(names.schema, names.role, stored(asked_));
    let client: AmberxSqlClient;
    try { client = await connect(); } catch (e) { throw failed(e); }
    const rowsOf = (r: Awaited<SqlAnswer>): Rows => (Array.isArray(r?.rows) ? r.rows : []);
    const out: Rows[] = [];
    let error: unknown;
    let wrong = false;
    let broken = false;
    try {
      try { await client.query(open); } catch (e) { known.delete(owner); throw e; }
      for (const [text, params] of stmts) out.push(rowsOf(params === undefined ? await client.query(text) : await client.query(text, params)));
    } catch (e) { wrong = true; error = e; }
    // the transaction ends here whatever happened, and with it the role; one that cannot be ended may still hold
    // the role, so that connection is thrown away instead of going back to the pool
    try { await client.query(wrong ? AMBERX_WALL_SQL.rollback : AMBERX_WALL_SQL.commit); } catch (e) { broken = true; if (!wrong) { wrong = true; error = e; } }
    try { client.release(broken ? true : undefined); } catch { /* the pool already dropped it */ }
    if (wrong) throw failed(error);
    return out;
  };
  /**
   * The stores' own statements: one call each, so a read or a save is one round trip. An owner with a schema is
   * asked through its schema's own function, which runs as the schema's role for that call only (`wallCall`). An
   * owner this process has not seen a schema of goes through the installer's `run`: a read answers nothing when
   * there is none, a save makes the schema first.
   */
  const store1 = async (owner: string, name: StoreSql, make: boolean, params: unknown[]): Promise<Rows> => {
    const schema = ownerSchema(owner);
    const p = [who(), params[0] ?? null, params[1] ?? null, params[2] ?? null, params[3] ?? null];
    if (fast === null) await refresh();
    else if (Date.now() - asked > 60_000) void refresh().catch(() => {});
    const rowsOf = (rows: Rows): Rows => rows.map((r) => (isObj(r.j) ? r.j : {}));
    if (fast!.has(owner)) {
      try { return rowsOf(await admin(wallCall(schema), [name, ...p])); } catch (e) {
        // the schema went since it was last seen (uninstalled elsewhere): ask the long way, which knows
        if (!(e instanceof AmberxDbError) || !e.sqlState || !GONE.has(e.sqlState) || !/amberx_do|schema/.test(e.message)) throw e;
        fast!.delete(owner);
      }
    }
    const rows = rowsOf(await admin(AMBERX_WALL_SQL.run, [owner, name, make, ...p]));
    if (make) fast!.add(owner);
    return rows;
  };
  const read = (owner: string, name: StoreSql, params: unknown[]): Promise<Rows> => store1(owner, name, false, params);
  const write = async (owner: string, name: StoreSql, params: unknown[]): Promise<void> => { await store1(owner, name, true, params); };

  const settings = (ownerIn: string): DbSettings => {
    const owner = ownerOf(ownerIn);
    return Object.freeze({
      all: async () => Object.fromEntries((await read(owner, 'settingsAll', [owner])).map((r) => [String(r.key), r.value])),
      get: async (key: string, fallback: unknown = null) => first(await read(owner, 'settingGet', [owner, keyOf(key)]), 'value', fallback),
      set: async (key: string, value: unknown) => { await write(owner, 'settingSet', [owner, keyOf(key), saved(`setting "${key}"`, value)]); },
      delete: async (key: string) => { await read(owner, 'settingDelete', [owner, keyOf(key)]); },
      replace: async (values: Record<string, unknown>) => {
        if (!isObj(values)) invalid('settings are saved as keys and values');
        for (const [k, v] of Object.entries(values)) { keyOf(k); saved(`setting "${k}"`, v); }
        await write(owner, 'settingsReplace', [owner, saved('settings', values)]);
      },
      clear: async () => { await read(owner, 'settingsClear', [owner]); },
    });
  };

  const table = (ownerIn: string, tableIn: string): DbTable => {
    const owner = ownerOf(ownerIn);
    const tbl = nameOf('table', tableIn);
    return Object.freeze({
      get: async (id: string, fallback: unknown = null) => first(await read(owner, 'rowGet', [owner, tbl, nameOf('row id', id)]), 'data', fallback),
      put: async (id: string, data: unknown) => { await write(owner, 'rowPut', [owner, tbl, nameOf('row id', id), saved(`row "${id}"`, data)]); },
      delete: async (id: string) => { await read(owner, 'rowDelete', [owner, tbl, nameOf('row id', id)]); },
      ids: async () => (await read(owner, 'rowIds', [owner, tbl])).map((r) => String(r.id)),
    });
  };

  const keys = async (ownerIn: string): Promise<string[]> => {
    const owner = ownerOf(ownerIn);
    const [hasSettings, rows, docs] = await Promise.all([read(owner, 'settingsAll', [owner]), read(owner, 'rowsOf', [owner]), read(owner, 'docNames', [owner])]);
    return [
      ...(hasSettings.length ? [DB_SETTINGS_PATH] : []),
      ...rows.map((r) => `${DB_TABLES_DIR}/${String(r.tbl)}/${String(r.id)}${ROW_SUFFIX}`),
      ...docs.map((r) => String(r.name)),
    ].sort();
  };

  const install = async (ownerIn: string, opts: { migrations?: DbMigration[] } = {}): Promise<{ schema: string; applied: number[] }> => {
    const owner = ownerOf(ownerIn);
    const plan = planOf(opts.migrations);
    const names = (await namesOf(owner, true))!;
    fast?.add(owner);
    const applied: number[] = [];
    if (plan.length) {
      const have = new Set((await read(owner, 'migrationsOf', [])).map((r) => Number(r.version)));
      for (const m of plan) {
        if (have.has(m.version)) continue;
        // one transaction: the tables and the number that says they are made land together or not at all
        await under(owner, true, [...m.sql.map((s): Stmt => [s]), [AMBERX_SQL.migrationPut, [String(m.version)]]]);
        applied.push(m.version);
      }
    }
    return { schema: names.schema, applied };
  };

  const uninstall = async (ownerIn: string): Promise<number> => {
    const owner = ownerOf(ownerIn);
    ownerSchema(owner);
    const user = who();
    let things = 0;
    let whole = false;
    try {
      const rows = await admin(AMBERX_WALL_SQL.uninstall, [owner, user]);
      things = Number(first(rows, 'things', 0));
      whole = first(rows, 'dropped', false) === true;
    } finally { known.delete(owner); if (whole) fast?.delete(owner); }
    // what the owner offered others goes with its schema; one user's uninstall leaves the owner's offer standing,
    // and a schema that stays is still asked the short way
    if (whole) offers.delete(owner);
    // the records are in the backup now: what the owner kept outside Postgres (its files) goes with it when the
    // whole schema went; one user's files in a schema that stays are in its trash
    await told('uninstall', owner, { user, whole });
    return things;
  };

  const restore = async (ownerIn: string, opts: { migrations?: DbMigration[] } = {}): Promise<number> => {
    const owner = ownerOf(ownerIn);
    if (opts.migrations?.length) await install(owner, opts);
    else ownerSchema(owner);
    const user = who();
    const rows = await admin(AMBERX_WALL_SQL.restore, [owner, user]);
    fast?.add(owner);
    await told('restore', owner, { user, whole: first(rows, 'whole', true) === true });
    return Number(first(rows, 'things', 0));
  };

  const run = async (ownerIn: string, text: string, params: unknown[] = []): Promise<Rows> => {
    const owner = ownerOf(ownerIn);
    if (typeof text !== 'string' || !RUN_RE.test(text) || text.includes(';')) invalid('one SELECT, INSERT, UPDATE or DELETE at a time, with no ";" in it (values go in as parameters)');
    if (!Array.isArray(params)) invalid('parameters are a list');
    return (await under(owner, true, [[text, params]]))?.[0] ?? [];
  };

  const offer = (ownerIn: string, offered: DbOffer | null): void => {
    const owner = ownerOf(ownerIn);
    if (offered === null) { offers.delete(owner); return; }
    if (!isObj(offered) || !isObj(offered.settings)) invalid('an offer names settings');
    const who = (what: string, v: unknown): readonly string[] | '*' | undefined => {
      if (v === undefined || v === '*') return v as undefined | '*';
      if (!Array.isArray(v)) return invalid(`${what} is a list of owners, or '*'`);
      return Object.freeze(v.map((x) => ownerOf(x)));
    };
    const mine: Record<string, DbOfferedSetting> = {};
    for (const [key, s] of Object.entries(offered.settings)) {
      keyOf(key);
      if (!isObj(s)) invalid(`setting "${key}" is offered with who may read and change it`);
      const read = who(`who may read "${key}"`, s.read);
      const write = who(`who may change "${key}"`, s.write);
      if (write !== undefined && typeof s.check !== 'function') invalid(`setting "${key}" may be changed by others, so its owner must check every value (check)`);
      mine[key] = Object.freeze({ ...(read !== undefined ? { read } : {}), ...(write !== undefined ? { write, check: s.check as DbOfferedSetting['check'] } : {}) });
    }
    offers.set(owner, Object.freeze({ settings: Object.freeze(mine) }));
  };

  const shared = (askerIn: string, ownerIn: string): DbShared => {
    const asker = ownerOf(askerIn);
    const owner = ownerOf(ownerIn);
    const may = (list: readonly string[] | '*' | undefined) => list === '*' || (Array.isArray(list) && list.includes(asker));
    const offered = (key: string, how: 'read' | 'write'): DbOfferedSetting => {
      const s = offers.get(owner)?.settings[keyOf(key)];
      if (!s || !may(s[how])) throw new AmberxDbError('refused', `"${owner}" does not offer "${key}" to "${asker}" to ${how === 'read' ? 'read' : 'change'}`);
      return s;
    };
    return Object.freeze({
      get: async (key: string, fallback: unknown = null) => { offered(key, 'read'); return first(await read(owner, 'settingGet', [owner, key]), 'value', fallback); },
      set: async (key: string, value: unknown) => {
        const s = offered(key, 'write');
        const text = saved(`setting "${key}"`, value);
        let ok = false;
        try { ok = s.check!(JSON.parse(text), asker) === true; } catch { ok = false; }
        if (!ok) throw new AmberxDbError('refused', `"${owner}" did not accept that value for "${key}"`);
        await write(owner, 'sharedSet', [owner, key, text, asker]);
      },
      offered: () => {
        const all = Object.entries(offers.get(owner)?.settings ?? {});
        return { read: all.filter(([, s]) => may(s.read)).map(([k]) => k).sort(), write: all.filter(([, s]) => may(s.write)).map(([k]) => k).sort() };
      },
    });
  };

  const changes = async (ownerIn: string): Promise<DbChange[]> => {
    const owner = ownerOf(ownerIn);
    return (await read(owner, 'changesOf', [])).map((r) => ({
      id: Number(r.id), at: r.at instanceof Date ? r.at.toISOString() : String(r.at), by: String(r.by), key: String(r.key), old: r.old ?? null, new: r.new ?? null,
    }));
  };

  const store = (ownerIn: string): DbStore => {
    const owner = ownerOf(ownerIn);
    const mine = settings(owner);
    return Object.freeze({
      value: async (rel: string, fallback: unknown = null) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') { const all = await mine.all(); return Object.keys(all).length ? all : fallback; }
        if (at.kind === 'row') return table(owner, at.tbl).get(at.id, fallback);
        return first(await read(owner, 'docGet', [owner, at.name]), 'data', fallback);
      },
      set: async (rel: string, data: unknown) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') await mine.replace(data as Record<string, unknown>);
        else if (at.kind === 'row') await table(owner, at.tbl).put(at.id, data);
        else await write(owner, 'docPut', [owner, at.name, saved(`"${at.name}"`, data)]);
        return { ok: true };
      },
      delete: async (rel: string) => {
        const at = placeOf(rel);
        if (at.kind === 'settings') await mine.clear();
        else if (at.kind === 'row') await table(owner, at.tbl).delete(at.id);
        else await read(owner, 'docDelete', [owner, at.name]);
        return { ok: true };
      },
      list: async (opts: { prefix?: string; after?: string } = {}) => {
        const prefix = opts.prefix ?? '';
        const after = opts.after ?? '';
        return { items: (await keys(owner)).filter((p) => p.startsWith(prefix) && p > after).map((path) => ({ path })), next: '' };
      },
    });
  };

  const migrate = async (): Promise<void> => {
    let version = 0;
    try { version = Number(first(await admin(AMBERX_WALL_SQL.ready), 'version', 0)); } catch (e) {
      throw new AmberxDbError('failed', `the database has not been set up for ${DB_FRAME} (the installer runs ${DB_SCHEMA_FILE} as a Postgres admin): ${(e as Error).message}`, (e as AmberxDbError).sqlState);
    }
    if (version < DB_SCHEMA_VERSION) throw new AmberxDbError('failed', `the database is set up as version ${version} of ${DB_FRAME} and this needs ${DB_SCHEMA_VERSION} (the installer runs ${DB_SCHEMA_FILE})`);
    // Postgres holds the wall between users, so it is asked: a table without it is a reason not to start (asked while
    // the old backups are dropped, so starting takes no longer for it than the slower of the two)
    const [unwalled, , id] = await Promise.all([admin(AMBERX_WALL_SQL.unwalled), admin(AMBERX_WALL_SQL.expire), admin(AMBERX_WALL_SQL.console)]);
    learn(id);
    const open = unwalled.map((r) => String(r.name));
    if (open.length) throw new AmberxDbError('failed', `${open.length} table${open.length === 1 ? ' is' : 's are'} not walled off by user (${open.slice(0, 5).join(', ')}${open.length > 5 ? ', …' : ''}): the installer runs ${DB_SCHEMA_FILE}, which walls them`);
  };

  return Object.freeze({
    frame: DB_FRAME,
    user: () => who(),
    for: (user: string) => { const u = userOf(user); return build(() => u); },
    users: async (ownerIn: string) => {
      const owner = ownerOf(ownerIn);
      ownerSchema(owner);
      // whose the console's rows are is asked with the owners: once, and again every minute
      if (fast === null) await refresh();
      else if (Date.now() - asked > 60_000) void refresh().catch(() => {});
      const rows = await admin(AMBERX_WALL_SQL.users, [owner]);
      return [...new Set(rows.map((r) => named(String(r.user_id))))].sort();
    },
    ownerAccount: async () => {
      const v = first(await admin(AMBERX_WALL_SQL.owned), 'owner', null) as { account?: unknown; at?: unknown; rows?: unknown } | null;
      if (!v || typeof v.account !== 'string' || !DB_USER_RE.test(v.account)) { consoleId = DB_CONSOLE_USER; return null; }
      consoleId = v.account;
      return { account: v.account, at: String(v.at ?? ''), rows: Number(v.rows ?? 0) };
    },
    migrate, settings, table, store, keys, install, uninstall, restore, purge: uninstall, run, offer, shared, changes,
    owners: async () => (await admin(AMBERX_WALL_SQL.installed)).map((r) => String(r.owner)).sort(),
    after,
    /** the stores' file statements, for amberx-files@1 and nobody else: `read` answers nothing for an owner with no schema */
    files: Object.freeze({ read: (owner: string, name: FileSql, params: unknown[] = []) => read(ownerOf(owner), name, params), write: (owner: string, name: FileSql, params: unknown[] = []) => write(ownerOf(owner), name, params) }),
  });
  };

  return build(o.user ? () => userOf(o.user!()) : () => DB_CONSOLE_USER);
}
