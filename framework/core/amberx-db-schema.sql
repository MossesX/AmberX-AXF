-- amberx-db@1: the tables the AmberX shell, its apps and its plugins keep everything in (Postgres on axHub).
-- Generated from AMBERX_DB_SCHEMA in amberx-db.ts; change it there. Safe to run again.

CREATE TABLE IF NOT EXISTS amberx_schema (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS amberx_settings (
  owner TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, key)
);

CREATE TABLE IF NOT EXISTS amberx_rows (
  owner TEXT NOT NULL,
  tbl TEXT NOT NULL,
  id TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, tbl, id)
);

CREATE TABLE IF NOT EXISTS amberx_docs (
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, name)
);

INSERT INTO amberx_schema (version) VALUES (1) ON CONFLICT (version) DO NOTHING;
