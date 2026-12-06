"""Write side of the Text Threads store: imports and what an import adds.

Discovered by server/store.py through the ``*Mixin`` class name. The importer
calls, per backup: create_import, then for each conversation upsert_thread,
add_message / add_attachment, refresh_thread_stats and
set_import_thread_counts, and finally update_import with the totals.

Wrap a batch in ``with store.transaction():`` to commit it in one go.
"""

from datetime import datetime

from psycopg import sql
from psycopg.rows import dict_row

IMPORT_STATUSES = ("uploaded", "importing", "done", "failed")

_IMPORT_FIELDS = (
    "filename",
    "size_bytes",
    "status",
    "claimed_count",
    "sms_count",
    "mms_count",
    "attachment_count",
    "new_messages",
    "error",
    "finished_at",
)

_IMPORT_COLS = (
    "id, filename, size_bytes, status, claimed_count, sms_count, mms_count, "
    "attachment_count, new_messages, error, created_at, finished_at"
)


def _row(row):
    if row is None:
        return None
    return {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in row.items()}


def _text(value):
    """Postgres text cannot hold NUL; a backup occasionally carries one."""
    if value is None:
        return None
    return str(value).replace("\x00", "")


class ImportsMixin:
    # -- imports ---------------------------------------------------------

    def create_import(self, filename, size):
        """Record an uploaded backup file (status ``uploaded``); return its id."""
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_imports (filename, size_bytes) VALUES (%s, %s) RETURNING id",
                (_text(filename) or "", int(size or 0)),
            )
            return cur.fetchone()[0]

    def update_import(self, id, **fields):
        """Set columns of one import. Returns True when the import exists.

        Accepts filename, size_bytes, status, claimed_count, sms_count,
        mms_count, attachment_count, new_messages, error, finished_at.
        Moving to ``done`` or ``failed`` stamps finished_at unless given.
        """
        unknown = sorted(set(fields) - set(_IMPORT_FIELDS))
        if unknown:
            raise ValueError(f"unknown import field(s): {', '.join(unknown)}")
        status = fields.get("status")
        if status is not None and status not in IMPORT_STATUSES:
            raise ValueError(f"unknown import status: {status!r}")
        if "error" in fields:
            fields["error"] = _text(fields["error"])
        sets = [sql.SQL("{} = %s").format(sql.Identifier(k)) for k in fields]
        args = list(fields.values())
        if status in ("done", "failed") and "finished_at" not in fields:
            sets.append(sql.SQL("finished_at = now()"))
        with self.conn() as c, c.cursor() as cur:
            if not sets:
                cur.execute("SELECT 1 FROM tt_imports WHERE id = %s", (id,))
                return cur.fetchone() is not None
            cur.execute(
                sql.SQL("UPDATE tt_imports SET {} WHERE id = %s").format(sql.SQL(", ").join(sets)),
                args + [id],
            )
            return cur.rowcount > 0

    def list_imports(self):
        """All imports, newest first."""
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(f"SELECT {_IMPORT_COLS} FROM tt_imports ORDER BY created_at DESC, id DESC")
            return [_row(r) for r in cur.fetchall()]

    def get_import(self, id):
        """One import with its per-thread report under ``threads``, or None.

        Each thread entry: thread_id, name (custom name when set), numbers,
        is_group, sms, mms, attachments, new_messages.
        """
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(f"SELECT {_IMPORT_COLS} FROM tt_imports WHERE id = %s", (id,))
            out = _row(cur.fetchone())
            if out is None:
                return None
            cur.execute(
                "SELECT it.thread_id, COALESCE(t.custom_name, t.name) AS name, t.numbers, "
                "t.is_group, it.sms, it.mms, it.attachments, it.new_messages "
                "FROM tt_import_threads it JOIN tt_threads t ON t.id = it.thread_id "
                "WHERE it.import_id = %s "
                "ORDER BY (it.sms + it.mms) DESC, lower(COALESCE(t.custom_name, t.name)), t.id",
                (id,),
            )
            threads = []
            for r in cur.fetchall():
                r["numbers"] = list(r["numbers"] or [])
                threads.append(r)
            out["threads"] = threads
            return out

    # -- threads and messages --------------------------------------------

    def upsert_thread(self, key, numbers, name, is_group):
        """Find or create the thread for a participant key; return its id.

        A later backup refreshes name and numbers (contact names change); an
        empty name never overwrites a known one, and custom_name is untouched.
        """
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_threads (key, numbers, name, is_group) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT (key) DO UPDATE SET "
                "numbers = EXCLUDED.numbers, is_group = EXCLUDED.is_group, "
                "name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE tt_threads.name END "
                "RETURNING id",
                (key, [str(n) for n in (numbers or [])], _text(name) or "", bool(is_group)),
            )
            return cur.fetchone()[0]

    def add_message(self, thread_id, msg, import_id):
        """Insert one message; return its id, or None when it is already there.

        ``msg`` keys: dedupe, kind (sms|mms), direction (in|out),
        sender_number, sender_name, body, sent_at (ms UTC).
        """
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_messages (thread_id, dedupe, kind, direction, sender_number, "
                "sender_name, body, sent_at, import_id) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (thread_id, dedupe) DO NOTHING RETURNING id",
                (
                    thread_id,
                    msg["dedupe"],
                    msg["kind"],
                    msg["direction"],
                    _text(msg.get("sender_number")),
                    _text(msg.get("sender_name")),
                    _text(msg.get("body")) or "",
                    int(msg["sent_at"]),
                    import_id,
                ),
            )
            row = cur.fetchone()
            return row[0] if row else None

    def add_attachment(self, message_id, seq, content_type, filename, path, size_bytes):
        """Record one extracted file of a message; return the attachment id.

        ``path`` is relative to data_dir. Writing the same (message, seq)
        again replaces the row, so a retried import does not duplicate it.
        """
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_attachments (message_id, seq, content_type, filename, path, size_bytes) "
                "VALUES (%s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (message_id, seq) DO UPDATE SET content_type = EXCLUDED.content_type, "
                "filename = EXCLUDED.filename, path = EXCLUDED.path, size_bytes = EXCLUDED.size_bytes "
                "RETURNING id",
                (
                    message_id,
                    int(seq),
                    _text(content_type) or "application/octet-stream",
                    _text(filename),
                    str(path),
                    int(size_bytes or 0),
                ),
            )
            return cur.fetchone()[0]

    def refresh_thread_stats(self, thread_id):
        """Recompute message_count, first_at, last_at and media_bytes."""
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "UPDATE tt_threads t SET "
                "message_count = s.n, first_at = s.first_at, last_at = s.last_at, "
                "media_bytes = s.media_bytes "
                "FROM (SELECT "
                " (SELECT count(*) FROM tt_messages WHERE thread_id = %(t)s) AS n, "
                " (SELECT min(sent_at) FROM tt_messages WHERE thread_id = %(t)s) AS first_at, "
                " (SELECT max(sent_at) FROM tt_messages WHERE thread_id = %(t)s) AS last_at, "
                " (SELECT COALESCE(sum(a.size_bytes), 0) FROM tt_attachments a "
                "  JOIN tt_messages m ON m.id = a.message_id WHERE m.thread_id = %(t)s) AS media_bytes"
                ") s WHERE t.id = %(t)s",
                {"t": thread_id},
            )
            return cur.rowcount > 0

    def set_import_thread_counts(self, import_id, thread_id, sms, mms, attachments, new_messages):
        """Store what one import found in one thread (replaces earlier counts)."""
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_import_threads (import_id, thread_id, sms, mms, attachments, new_messages) "
                "VALUES (%s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (import_id, thread_id) DO UPDATE SET sms = EXCLUDED.sms, "
                "mms = EXCLUDED.mms, attachments = EXCLUDED.attachments, "
                "new_messages = EXCLUDED.new_messages",
                (import_id, thread_id, int(sms), int(mms), int(attachments), int(new_messages)),
            )
