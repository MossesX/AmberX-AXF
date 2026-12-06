-- Text Threads schema. Every statement is idempotent: store.py runs this file
-- on each start (under an advisory lock), so new migrations are appended as
-- CREATE ... IF NOT EXISTS / ALTER ... ADD COLUMN IF NOT EXISTS statements.
--
-- Conventions
--   * message times (sent_at, first_at, last_at) are bigint milliseconds UTC,
--     exactly as the backup file carries them;
--   * bookkeeping times (created_at, finished_at, expires_at, revoked_at) are
--     timestamptz;
--   * attachment paths are relative to the configured data_dir.

CREATE TABLE IF NOT EXISTS tt_imports (
    id               bigserial PRIMARY KEY,
    filename         text        NOT NULL,
    size_bytes       bigint      NOT NULL DEFAULT 0,
    status           text        NOT NULL DEFAULT 'uploaded'
                     CHECK (status IN ('uploaded', 'importing', 'done', 'failed')),
    claimed_count    integer,                       -- count="" on the <smses> root
    sms_count        integer     NOT NULL DEFAULT 0,
    mms_count        integer     NOT NULL DEFAULT 0,
    attachment_count integer     NOT NULL DEFAULT 0,
    new_messages     integer     NOT NULL DEFAULT 0,
    error            text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    finished_at      timestamptz
);

CREATE TABLE IF NOT EXISTS tt_threads (
    id            bigserial PRIMARY KEY,
    key           text    NOT NULL UNIQUE,          -- stable participant key
    name          text    NOT NULL DEFAULT '',      -- from the backup's contact names
    custom_name   text,                             -- set by rename; wins over name
    numbers       text[]  NOT NULL DEFAULT '{}',
    is_group      boolean NOT NULL DEFAULT false,
    message_count integer NOT NULL DEFAULT 0,
    first_at      bigint,
    last_at       bigint,
    media_bytes   bigint  NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tt_messages (
    id            bigserial PRIMARY KEY,
    thread_id     bigint NOT NULL REFERENCES tt_threads (id) ON DELETE CASCADE,
    dedupe        text   NOT NULL,
    kind          text   NOT NULL CHECK (kind IN ('sms', 'mms')),
    direction     text   NOT NULL CHECK (direction IN ('in', 'out')),
    sender_number text,
    sender_name   text,
    body          text   NOT NULL DEFAULT '',
    sent_at       bigint NOT NULL,
    import_id     bigint REFERENCES tt_imports (id) ON DELETE SET NULL,
    CONSTRAINT tt_messages_thread_dedupe_key UNIQUE (thread_id, dedupe)
);

CREATE INDEX IF NOT EXISTS tt_messages_thread_sent_idx
    ON tt_messages (thread_id, sent_at, id);
CREATE INDEX IF NOT EXISTS tt_messages_import_idx
    ON tt_messages (import_id);

-- Search inside a thread. The full-text index needs no extension and is always
-- present; the trigram index (substring / ILIKE search) is added when pg_trgm
-- can be enabled, and skipped quietly on servers where it cannot.
CREATE INDEX IF NOT EXISTS tt_messages_body_fts_idx
    ON tt_messages USING gin (to_tsvector('simple', body));

DO $$
BEGIN
    BEGIN
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'tt: pg_trgm not available (%), substring search runs unindexed', SQLERRM;
    END;
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        BEGIN
            CREATE INDEX IF NOT EXISTS tt_messages_body_trgm_idx
                ON tt_messages USING gin (body gin_trgm_ops);
        EXCEPTION WHEN OTHERS THEN
            RAISE NOTICE 'tt: trigram index not created (%)', SQLERRM;
        END;
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS tt_attachments (
    id           bigserial PRIMARY KEY,
    message_id   bigint  NOT NULL REFERENCES tt_messages (id) ON DELETE CASCADE,
    seq          integer NOT NULL DEFAULT 0,
    content_type text    NOT NULL DEFAULT 'application/octet-stream',
    filename     text,
    path         text    NOT NULL,                  -- relative to data_dir
    size_bytes   bigint  NOT NULL DEFAULT 0,
    CONSTRAINT tt_attachments_message_seq_key UNIQUE (message_id, seq)
);

CREATE TABLE IF NOT EXISTS tt_shares (
    id            bigserial PRIMARY KEY,
    thread_id     bigint NOT NULL REFERENCES tt_threads (id) ON DELETE CASCADE,
    token_hash    text   NOT NULL UNIQUE,           -- the token itself is never stored
    passcode_hash text,
    expires_at    timestamptz,
    revoked_at    timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tt_shares_thread_idx ON tt_shares (thread_id);

CREATE TABLE IF NOT EXISTS tt_import_threads (
    import_id    bigint  NOT NULL REFERENCES tt_imports (id) ON DELETE CASCADE,
    thread_id    bigint  NOT NULL REFERENCES tt_threads (id) ON DELETE CASCADE,
    sms          integer NOT NULL DEFAULT 0,
    mms          integer NOT NULL DEFAULT 0,
    attachments  integer NOT NULL DEFAULT 0,
    new_messages integer NOT NULL DEFAULT 0,
    PRIMARY KEY (import_id, thread_id)
);

CREATE INDEX IF NOT EXISTS tt_import_threads_thread_idx ON tt_import_threads (thread_id);
