"""Tests for the read-side store mixins (threads, messages, attachments, shares).

Needs a Postgres URL in TT_TEST_DATABASE_URL; skipped when it is unset. Each
test module run works in its own throwaway schema, which is dropped afterwards.
"""

import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

URL = os.environ.get("TT_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="TT_TEST_DATABASE_URL is not set")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

psycopg = pytest.importorskip("psycopg")

from store_parts.shares import SharesMixin  # noqa: E402
from store_parts.threads import ThreadsMixin  # noqa: E402

SCHEMA_SQL = """
CREATE TABLE tt_threads (
  id bigserial PRIMARY KEY, key text UNIQUE NOT NULL, name text, custom_name text,
  numbers text[] NOT NULL DEFAULT '{}', is_group boolean NOT NULL DEFAULT false,
  message_count integer NOT NULL DEFAULT 0, first_at bigint, last_at bigint,
  media_bytes bigint NOT NULL DEFAULT 0
);
CREATE TABLE tt_messages (
  id bigserial PRIMARY KEY, thread_id bigint NOT NULL REFERENCES tt_threads(id),
  dedupe text NOT NULL, kind text NOT NULL, direction text NOT NULL,
  sender_number text, sender_name text, body text, sent_at bigint NOT NULL, import_id bigint
);
CREATE TABLE tt_attachments (
  id bigserial PRIMARY KEY, message_id bigint NOT NULL REFERENCES tt_messages(id),
  seq integer NOT NULL DEFAULT 0, content_type text, filename text, path text, size_bytes bigint
);
CREATE TABLE tt_shares (
  id bigserial PRIMARY KEY, thread_id bigint NOT NULL REFERENCES tt_threads(id),
  token_hash text UNIQUE NOT NULL, passcode_hash text, expires_at timestamptz,
  revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
"""


class Store(ThreadsMixin, SharesMixin):
    def __init__(self, url, schema):
        self.url = url
        self.schema = schema

    def conn(self):
        return psycopg.connect(self.url, options=f"-c search_path={self.schema}")


@pytest.fixture()
def store():
    schema = "tt_test_" + uuid.uuid4().hex[:12]
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"CREATE SCHEMA {schema}")
    s = Store(URL, schema)
    with s.conn() as c:
        c.execute(SCHEMA_SQL)
    try:
        yield s
    finally:
        with psycopg.connect(URL, autocommit=True) as c:
            c.execute(f"DROP SCHEMA {schema} CASCADE")


def add_thread(s, key, name, numbers=("+15550001",), last_at=None):
    with s.conn() as c:
        return c.execute(
            "INSERT INTO tt_threads (key, name, numbers, last_at) VALUES (%s, %s, %s, %s) RETURNING id",
            (key, name, list(numbers), last_at),
        ).fetchone()[0]


def add_message(s, thread_id, sent_at, body, direction="in", sender_name=None):
    with s.conn() as c:
        return c.execute(
            "INSERT INTO tt_messages (thread_id, dedupe, kind, direction, sender_name, body, sent_at) "
            "VALUES (%s, %s, 'sms', %s, %s, %s, %s) RETURNING id",
            (thread_id, uuid.uuid4().hex, direction, sender_name, body, sent_at),
        ).fetchone()[0]


def add_attachment(s, message_id, seq, path):
    with s.conn() as c:
        return c.execute(
            "INSERT INTO tt_attachments (message_id, seq, content_type, filename, path, size_bytes) "
            "VALUES (%s, %s, 'image/jpeg', 'a.jpg', %s, 10) RETURNING id",
            (message_id, seq, path),
        ).fetchone()[0]


def fill(s, tid, count, start=1000, step=1000):
    return [add_message(s, tid, start + i * step, f"msg {i}") for i in range(count)]


def test_list_get_rename_thread(store):
    a = add_thread(store, "a", "Alice", last_at=100)
    b = add_thread(store, "b", "Bob", numbers=("+1", "+2"), last_at=200)
    rows = store.list_threads()
    assert [r["id"] for r in rows] == [b, a]
    assert rows[0]["numbers"] == ["+1", "+2"]
    assert rows[0]["share"] is None
    assert store.get_thread(999999) is None

    t = store.rename_thread(a, "  Mom  ")
    assert t["custom_name"] == "Mom" and t["display_name"] == "Mom" and t["name"] == "Alice"
    t = store.rename_thread(a, "")
    assert t["custom_name"] is None and t["display_name"] == "Alice"
    assert store.rename_thread(999999, "x") is None


def test_live_share_on_thread(store):
    tid = add_thread(store, "a", "Alice")
    past = datetime.now(timezone.utc) - timedelta(days=1)
    future = datetime.now(timezone.utc) + timedelta(days=1)
    store.create_share(tid, "expired", None, past)
    assert store.get_thread(tid)["share"] is None
    sid = store.create_share(tid, "good", "pc", future)
    share = store.get_thread(tid)["share"]
    assert share["id"] == sid and share["has_passcode"] is True
    assert store.list_threads()[0]["share"]["id"] == sid
    store.revoke_share(sid)
    assert store.get_thread(tid)["share"] is None


def test_newest_page_and_paging(store):
    tid = add_thread(store, "a", "Alice")
    ids = fill(store, tid, 25)
    other = add_thread(store, "b", "Bob")
    fill(store, other, 5)

    page = store.list_messages(tid, limit=10)
    assert [m["id"] for m in page["messages"]] == ids[15:]
    assert page["has_more_before"] is True and page["has_more_after"] is False

    page = store.list_messages(tid, before=ids[15], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[5:15]
    assert page["has_more_before"] is True and page["has_more_after"] is True

    page = store.list_messages(tid, before=ids[5], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[:5]
    assert page["has_more_before"] is False

    page = store.list_messages(tid, after=ids[0], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[1:11]
    assert page["has_more_before"] is True and page["has_more_after"] is True

    page = store.list_messages(tid, after=ids[20], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[21:]
    assert page["has_more_after"] is False

    # An anchor from another thread returns nothing.
    foreign = store.list_messages(other, limit=1)["messages"][0]["id"]
    assert store.list_messages(tid, before=foreign)["messages"] == []


def test_same_timestamp_ties_break_on_id(store):
    tid = add_thread(store, "a", "Alice")
    ids = [add_message(store, tid, 5000, f"m{i}") for i in range(6)]
    page = store.list_messages(tid, before=ids[3], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[:3]
    page = store.list_messages(tid, after=ids[3], limit=10)
    assert [m["id"] for m in page["messages"]] == ids[4:]


def test_around_timestamp(store):
    tid = add_thread(store, "a", "Alice")
    ids = fill(store, tid, 30)  # sent_at = 1000, 2000, ... 30000
    page = store.list_messages(tid, around=15500, limit=10)
    got = [m["id"] for m in page["messages"]]
    assert got == ids[10:20]
    assert page["has_more_before"] is True and page["has_more_after"] is True

    page = store.list_messages(tid, around=0, limit=10)
    assert [m["id"] for m in page["messages"]] == ids[:5]
    assert page["has_more_before"] is False and page["has_more_after"] is True


def test_attachments_on_messages_and_get_attachment(store):
    tid = add_thread(store, "a", "Alice")
    mid = add_message(store, tid, 1000, "photo")
    a2 = add_attachment(store, mid, 2, "/data/b.jpg")
    a1 = add_attachment(store, mid, 1, "/data/a.jpg")
    msg = store.list_messages(tid)["messages"][0]
    assert [a["id"] for a in msg["attachments"]] == [a1, a2]
    assert "path" not in msg["attachments"][0]

    att = store.get_attachment(a1)
    assert att["thread_id"] == tid and att["path"] == "/data/a.jpg"
    assert store.get_attachment(999999) is None


def test_search(store):
    tid = add_thread(store, "a", "Alice")
    add_message(store, tid, 1000, "Happy birthday!")
    add_message(store, tid, 2000, "see you at 50% off")
    add_message(store, tid, 3000, "hello", sender_name="Birthday Bot")
    other = add_thread(store, "b", "Bob")
    add_message(store, other, 1000, "birthday too")

    hits = store.search_messages(tid, "BIRTHDAY")
    assert [m["sent_at"] for m in hits] == [1000, 3000]
    assert [m["body"] for m in store.search_messages(tid, "50%")] == ["see you at 50% off"]
    assert len(store.search_messages(tid, "%")) == 1
    assert store.search_messages(tid, "   ") == []
    assert len(store.search_messages(tid, "birthday", limit=1)) == 1
    assert store.search_messages(tid, "birthday", limit=1)[0]["sent_at"] == 3000


def test_delete_thread_cascades(store):
    tid = add_thread(store, "a", "Alice")
    keep = add_thread(store, "b", "Bob")
    m1 = add_message(store, tid, 1000, "x")
    add_attachment(store, m1, 1, "/data/1.jpg")
    add_attachment(store, m1, 2, "/data/2.mp4")
    km = add_message(store, keep, 1000, "y")
    add_attachment(store, km, 1, "/data/keep.jpg")
    store.create_share(tid, "tok", None, None)

    paths = store.delete_thread(tid)
    assert sorted(paths) == ["/data/1.jpg", "/data/2.mp4"]
    assert store.get_thread(tid) is None
    assert store.list_shares(tid) == []
    assert store.get_share_by_token_hash("tok") is None
    assert store.list_messages(keep)["messages"][0]["attachments"][0]["filename"] == "a.jpg"
    assert store.delete_thread(tid) == []


def test_shares(store):
    tid = add_thread(store, "a", "Alice")
    other = add_thread(store, "b", "Bob")
    s1 = store.create_share(tid, "h1", "pass-hash", None)
    s2 = store.create_share(other, "h2", None, datetime.now(timezone.utc) + timedelta(hours=1))
    assert isinstance(s1, int)

    got = store.get_share_by_token_hash("h1")
    assert got["id"] == s1 and got["thread_id"] == tid
    assert got["passcode_hash"] == "pass-hash" and got["live"] is True
    assert store.get_share_by_token_hash("nope") is None
    assert store.get_share_by_token_hash("") is None

    all_shares = store.list_shares()
    assert {s["id"] for s in all_shares} == {s1, s2}
    assert all("passcode_hash" not in s and "token_hash" not in s for s in all_shares)
    assert [s["id"] for s in store.list_shares(other)] == [s2]
    assert store.list_shares(other)[0]["has_passcode"] is False

    assert store.revoke_share(s1) is True
    revoked = store.get_share_by_token_hash("h1")
    assert revoked["live"] is False and revoked["revoked_at"] is not None
    first = revoked["revoked_at"]
    store.revoke_share(s1)
    assert store.get_share_by_token_hash("h1")["revoked_at"] == first
    assert store.revoke_share(999999) is False
