-- amberx-db@1: a schema and a role for every app, every plugin and the shell (Postgres on axHub).
-- Generated from the bootstrap in amberx-db.ts; change it there. Run by the installer as a Postgres admin:
--   psql -X --set ON_ERROR_STOP=1 -v login=<the console's login role> -d <database> -f amberx-db-schema.sql
-- One transaction, safe to run again. It also moves the three shared tables of the first version into the
-- schemas (counts and contents compared; the old tables are kept 14 days in amberx_backup).

BEGIN;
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
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingsAll', $q$SELECT key, value FROM %1$I.amberx_settings WHERE owner = $1 ORDER BY key$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingGet', $q$SELECT value FROM %1$I.amberx_settings WHERE owner = $1 AND key = $2$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingSet', $q$INSERT INTO %1$I.amberx_settings (owner, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingDelete', $q$DELETE FROM %1$I.amberx_settings WHERE owner = $1 AND key = $2$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingsReplace', $q$WITH gone AS (DELETE FROM %1$I.amberx_settings WHERE owner = $1 AND key NOT IN (SELECT jsonb_object_keys($2::jsonb))) INSERT INTO %1$I.amberx_settings (owner, key, value) SELECT $1, e.key, e.value FROM jsonb_each($2::jsonb) AS e ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('settingsClear', $q$DELETE FROM %1$I.amberx_settings WHERE owner = $1$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowGet', $q$SELECT data FROM %1$I.amberx_rows WHERE owner = $1 AND tbl = $2 AND id = $3$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowPut', $q$INSERT INTO %1$I.amberx_rows (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (user_id, owner, tbl, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowDelete', $q$DELETE FROM %1$I.amberx_rows WHERE owner = $1 AND tbl = $2 AND id = $3$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowIds', $q$SELECT id FROM %1$I.amberx_rows WHERE owner = $1 AND tbl = $2 ORDER BY id$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowsOf', $q$SELECT tbl, id FROM %1$I.amberx_rows WHERE owner = $1 ORDER BY tbl, id$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('rowsClear', $q$DELETE FROM %1$I.amberx_rows WHERE owner = $1$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('docGet', $q$SELECT data FROM %1$I.amberx_docs WHERE owner = $1 AND name = $2$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('docPut', $q$INSERT INTO %1$I.amberx_docs (owner, name, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('docDelete', $q$DELETE FROM %1$I.amberx_docs WHERE owner = $1 AND name = $2$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('docNames', $q$SELECT name FROM %1$I.amberx_docs WHERE owner = $1 ORDER BY name$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('docsClear', $q$DELETE FROM %1$I.amberx_docs WHERE owner = $1$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('sharedSet', $q$WITH was AS (SELECT value FROM %1$I.amberx_settings WHERE owner = $1 AND key = $2), put AS (INSERT INTO %1$I.amberx_settings (owner, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()) INSERT INTO %1$I.amberx_changes (by, key, old, new) VALUES ($4, $2, (SELECT value FROM was), $3::jsonb)$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('changesOf', $q$SELECT id, at, by, key, old, new FROM %1$I.amberx_changes ORDER BY id DESC LIMIT 500$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('migrationsOf', $q$SELECT version FROM %1$I.amberx_migrations ORDER BY version$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('migrationPut', $q$INSERT INTO %1$I.amberx_migrations (version) VALUES ($1::integer)$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('filePut', $q$INSERT INTO %1$I.amberx_files (id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at) SELECT r.id, r.name, coalesce(r.folder, $2), coalesce(r.mime, $2), r.kind, r.size, coalesce(r.sha256, $2), coalesce(r.who, $2), coalesce(r.tags, jsonb_build_array()), r.state, coalesce(r.meta, jsonb_build_object()), coalesce(r.created_at, now()), r.trashed_at FROM jsonb_to_record($1::jsonb) AS r(id text, name text, folder text, mime text, kind text, size bigint, sha256 text, who text, tags jsonb, state text, meta jsonb, created_at timestamptz, trashed_at timestamptz) ON CONFLICT (user_id, id) DO UPDATE SET name = EXCLUDED.name, folder = EXCLUDED.folder, mime = EXCLUDED.mime, kind = EXCLUDED.kind, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, tags = EXCLUDED.tags, state = EXCLUDED.state, meta = EXCLUDED.meta, trashed_at = EXCLUDED.trashed_at$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('fileGet', $q$SELECT id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at FROM %1$I.amberx_files WHERE id = $1$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('filesAll', $q$SELECT id, name, folder, mime, kind, size, sha256, who, tags, state, meta, created_at, trashed_at FROM %1$I.amberx_files ORDER BY created_at DESC, id LIMIT 20000$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('fileDelete', $q$DELETE FROM %1$I.amberx_files WHERE id = $1$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('fileUsage', $q$SELECT state, count(*) AS files, coalesce(sum(size), 0) AS bytes FROM %1$I.amberx_files GROUP BY state$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('grantPut', $q$INSERT INTO %1$I.amberx_file_grants (file, grantee, who) VALUES ($1, $2, $3) ON CONFLICT (user_id, file, grantee) DO NOTHING$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('grantGet', $q$SELECT file FROM %1$I.amberx_file_grants WHERE file = $1 AND grantee = $2$q$, true);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('grantDelete', $q$DELETE FROM %1$I.amberx_file_grants WHERE file = $1 AND grantee = $2$q$, false);
INSERT INTO amberx_admin.statements (name, body, answers) VALUES ('grantsOf', $q$SELECT file, grantee, who, at FROM %1$I.amberx_file_grants ORDER BY file, grantee$q$, true);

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
COMMIT;
