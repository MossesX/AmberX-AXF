"""Share-link rows (tt_shares) for the text-threads store.

Discovered by server/store.py through the ``*Mixin`` class name. The host
class provides ``self.conn()``, which yields a psycopg connection usable as a
context manager. Timestamps (expires_at, revoked_at, created_at) are
timestamptz columns; they are returned as ISO-8601 strings.
"""

from datetime import datetime

from psycopg.rows import dict_row

_LIVE_SQL = "(s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now()))"

_PUBLIC_COLS = (
    "s.id, s.thread_id, s.expires_at, s.revoked_at, s.created_at, "
    "(s.passcode_hash IS NOT NULL) AS has_passcode, "
    f"{_LIVE_SQL} AS live"
)


def _clean(row):
    if row is None:
        return None
    out = dict(row)
    for k, v in out.items():
        if isinstance(v, datetime):
            out[k] = v.isoformat()
    return out


class SharesMixin:
    def create_share(self, thread_id, token_hash, passcode_hash=None, expires_at=None):
        """Insert a share link for one thread and return its id."""
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "INSERT INTO tt_shares (thread_id, token_hash, passcode_hash, expires_at, created_at) "
                "VALUES (%s, %s, %s, %s, now()) RETURNING id",
                (thread_id, token_hash, passcode_hash, expires_at),
            )
            return cur.fetchone()[0]

    def get_share_by_token_hash(self, h):
        """Return the share for a token hash, or None.

        Includes ``passcode_hash`` (needed to check a passcode) and ``live``;
        callers must refuse the share when ``live`` is false.
        """
        if not h:
            return None
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(
                f"SELECT {_PUBLIC_COLS}, s.passcode_hash FROM tt_shares s WHERE s.token_hash = %s",
                (h,),
            )
            return _clean(cur.fetchone())

    def list_shares(self, thread_id=None):
        """All shares (newest first), optionally for one thread. Hashes are not returned."""
        sql = f"SELECT {_PUBLIC_COLS} FROM tt_shares s"
        args = ()
        if thread_id is not None:
            sql += " WHERE s.thread_id = %s"
            args = (thread_id,)
        sql += " ORDER BY s.created_at DESC, s.id DESC"
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(sql, args)
            return [_clean(r) for r in cur.fetchall()]

    def revoke_share(self, id):
        """Revoke a share at once. Returns True when a share was found."""
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "UPDATE tt_shares SET revoked_at = COALESCE(revoked_at, now()) WHERE id = %s",
                (id,),
            )
            return cur.rowcount > 0
