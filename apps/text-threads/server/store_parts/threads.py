"""Read side of the text-threads store: threads, messages, attachments.

Discovered by server/store.py through the ``*Mixin`` class name. The host
class provides ``self.conn()``, which yields a psycopg connection usable as a
context manager. ``sent_at`` is a bigint of UTC milliseconds; message paging
is ordered by (sent_at, id).
"""

from datetime import datetime

from psycopg.rows import dict_row

MAX_PAGE = 500

_THREAD_COLS = (
    "t.id, t.key, t.name, t.custom_name, COALESCE(t.custom_name, t.name) AS display_name, "
    "t.numbers, t.is_group, t.message_count, t.first_at, t.last_at, t.media_bytes"
)

_SHARE_JOIN = (
    "LEFT JOIN LATERAL ("
    " SELECT s.id, s.expires_at, s.created_at, (s.passcode_hash IS NOT NULL) AS has_passcode"
    " FROM tt_shares s"
    " WHERE s.thread_id = t.id AND s.revoked_at IS NULL"
    " AND (s.expires_at IS NULL OR s.expires_at > now())"
    " ORDER BY s.created_at DESC, s.id DESC LIMIT 1"
    ") sh ON true"
)

_SHARE_COLS = (
    "sh.id AS share_id, sh.expires_at AS share_expires_at, "
    "sh.created_at AS share_created_at, sh.has_passcode AS share_has_passcode"
)

_MSG_COLS = (
    "m.id, m.thread_id, m.kind, m.direction, m.sender_number, m.sender_name, "
    "m.body, m.sent_at, m.import_id"
)


def _iso(v):
    return v.isoformat() if isinstance(v, datetime) else v


def _thread_row(row):
    if row is None:
        return None
    out = {k: _iso(v) for k, v in row.items() if not k.startswith("share_")}
    out["numbers"] = list(out.get("numbers") or [])
    if row.get("share_id") is None:
        out["share"] = None
    else:
        out["share"] = {
            "id": row["share_id"],
            "expires_at": _iso(row["share_expires_at"]),
            "created_at": _iso(row["share_created_at"]),
            "has_passcode": bool(row["share_has_passcode"]),
        }
    return out


def _clamp(limit, default):
    try:
        n = int(limit)
    except (TypeError, ValueError):
        n = default
    return max(1, min(n, MAX_PAGE))


def _like_escape(q):
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class ThreadsMixin:
    # ---- threads -------------------------------------------------------

    def list_threads(self):
        """All threads, most recent activity first, each with its live share or None."""
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(
                f"SELECT {_THREAD_COLS}, {_SHARE_COLS} FROM tt_threads t {_SHARE_JOIN} "
                "ORDER BY t.last_at DESC NULLS LAST, t.id DESC"
            )
            return [_thread_row(r) for r in cur.fetchall()]

    def get_thread(self, id):
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(
                f"SELECT {_THREAD_COLS}, {_SHARE_COLS} FROM tt_threads t {_SHARE_JOIN} WHERE t.id = %s",
                (id,),
            )
            return _thread_row(cur.fetchone())

    def rename_thread(self, id, name):
        """Set the custom name; an empty name clears it. Returns the thread or None."""
        name = (name or "").strip() or None
        with self.conn() as c, c.cursor() as cur:
            cur.execute("UPDATE tt_threads SET custom_name = %s WHERE id = %s", (name, id))
            found = cur.rowcount > 0
        return self.get_thread(id) if found else None

    def delete_thread(self, id):
        """Delete a thread with its messages, attachments and shares.

        Returns the attachment file paths for the caller to remove from disk.
        """
        with self.conn() as c, c.cursor() as cur:
            cur.execute(
                "SELECT a.path FROM tt_attachments a JOIN tt_messages m ON m.id = a.message_id "
                "WHERE m.thread_id = %s AND a.path IS NOT NULL",
                (id,),
            )
            paths = [r[0] for r in cur.fetchall()]
            cur.execute(
                "DELETE FROM tt_attachments a USING tt_messages m "
                "WHERE m.id = a.message_id AND m.thread_id = %s",
                (id,),
            )
            cur.execute("DELETE FROM tt_messages WHERE thread_id = %s", (id,))
            cur.execute("DELETE FROM tt_shares WHERE thread_id = %s", (id,))
            cur.execute("DELETE FROM tt_threads WHERE id = %s", (id,))
        return paths

    # ---- messages ------------------------------------------------------

    def _attach(self, cur, messages):
        if not messages:
            return messages
        ids = [m["id"] for m in messages]
        cur.execute(
            "SELECT id, message_id, seq, content_type, filename, size_bytes "
            "FROM tt_attachments WHERE message_id = ANY(%s) ORDER BY message_id, seq, id",
            (ids,),
        )
        by_msg = {}
        for a in cur.fetchall():
            by_msg.setdefault(a["message_id"], []).append(dict(a))
        for m in messages:
            m["attachments"] = by_msg.get(m["id"], [])
        return messages

    def _page(self, cur, thread_id, cond, args, desc, n):
        """Fetch up to n messages matching cond; returns (ascending rows, more)."""
        order = "DESC" if desc else "ASC"
        cur.execute(
            f"SELECT {_MSG_COLS} FROM tt_messages m WHERE m.thread_id = %s {cond} "
            f"ORDER BY m.sent_at {order}, m.id {order} LIMIT %s",
            (thread_id, *args, n + 1),
        )
        rows = [dict(r) for r in cur.fetchall()]
        more = len(rows) > n
        rows = rows[:n]
        if desc:
            rows.reverse()
        return rows, more

    def _exists(self, cur, thread_id, cond, args):
        cur.execute(
            f"SELECT EXISTS (SELECT 1 FROM tt_messages m WHERE m.thread_id = %s {cond})",
            (thread_id, *args),
        )
        return bool(cur.fetchone()["exists"])

    def list_messages(self, thread_id, before=None, after=None, around=None, limit=100):
        """A page of messages ordered by (sent_at, id), each with its attachments.

        before / after: a message id; returns the page just older / newer than it.
        around: a UTC ms timestamp; returns a page centred on that moment.
        None of them: the newest page.
        """
        n = _clamp(limit, 100)
        empty = {"messages": [], "has_more_before": False, "has_more_after": False}
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            if before is not None or after is not None:
                anchor_id = before if before is not None else after
                cur.execute(
                    "SELECT sent_at, id FROM tt_messages WHERE id = %s AND thread_id = %s",
                    (anchor_id, thread_id),
                )
                anchor = cur.fetchone()
                if anchor is None:
                    return empty
                key = (anchor["sent_at"], anchor["id"])
                older = "AND (m.sent_at, m.id) < (%s, %s)"
                newer = "AND (m.sent_at, m.id) > (%s, %s)"
                if before is not None:
                    rows, more_before = self._page(cur, thread_id, older, key, True, n)
                    more_after = self._exists(cur, thread_id, "AND (m.sent_at, m.id) >= (%s, %s)", key)
                else:
                    rows, more_after = self._page(cur, thread_id, newer, key, False, n)
                    more_before = self._exists(cur, thread_id, "AND (m.sent_at, m.id) <= (%s, %s)", key)
            elif around is not None:
                ts = int(around)
                half = n // 2
                tail, more_after = self._page(cur, thread_id, "AND m.sent_at >= %s", (ts,), False, n - half)
                head, more_before = (
                    self._page(cur, thread_id, "AND m.sent_at < %s", (ts,), True, half)
                    if half
                    else ([], self._exists(cur, thread_id, "AND m.sent_at < %s", (ts,)))
                )
                rows = head + tail
            else:
                rows, more_before = self._page(cur, thread_id, "", (), True, n)
                more_after = False
            self._attach(cur, rows)
        return {"messages": rows, "has_more_before": more_before, "has_more_after": more_after}

    def search_messages(self, thread_id, q, limit=50):
        """Messages in one thread whose body or sender name contains q (case-insensitive).

        Returns the newest matches, ordered by (sent_at, id), with attachments.
        """
        q = (q or "").strip()
        if not q:
            return []
        n = _clamp(limit, 50)
        pat = f"%{_like_escape(q)}%"
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            rows, _ = self._page(
                cur,
                thread_id,
                "AND (m.body ILIKE %s OR m.sender_name ILIKE %s)",
                (pat, pat),
                True,
                n,
            )
            self._attach(cur, rows)
        return rows

    # ---- attachments ---------------------------------------------------

    def get_attachment(self, id):
        """One attachment with its file path and the thread it belongs to, or None."""
        with self.conn() as c, c.cursor(row_factory=dict_row) as cur:
            cur.execute(
                "SELECT a.id, a.message_id, a.seq, a.content_type, a.filename, a.path, "
                "a.size_bytes, m.thread_id "
                "FROM tt_attachments a JOIN tt_messages m ON m.id = a.message_id WHERE a.id = %s",
                (id,),
            )
            r = cur.fetchone()
            return dict(r) if r else None
