"""Store core and ImportsMixin against a real Postgres.

Set TT_TEST_DATABASE_URL to run; the tests are skipped otherwise. Each run
works in its own schema (dropped at the end), so any database will do.
"""

import os
import sys
import threading
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

APP_DIR = Path(__file__).resolve().parents[2]
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

DB_URL = os.environ.get("TT_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DB_URL, reason="TT_TEST_DATABASE_URL is not set")


def _url_with_schema(url, schema):
    import psycopg

    # public stays on the path so extension operators (pg_trgm) resolve.
    return psycopg.conninfo.make_conninfo(url, options=f"-c search_path={schema},public")


@pytest.fixture(scope="module")
def store():
    import psycopg

    from server.store import open_store

    schema = "tt_test_" + uuid.uuid4().hex[:12]
    with psycopg.connect(DB_URL, autocommit=True) as c:
        c.execute(f"CREATE SCHEMA {schema}")
    s = open_store(SimpleNamespace(database_url=_url_with_schema(DB_URL, schema)), pool_size=4)
    try:
        yield s
    finally:
        s.close()
        with psycopg.connect(DB_URL, autocommit=True) as c:
            c.execute(f"DROP SCHEMA {schema} CASCADE")


def _msg(n, **over):
    msg = {
        "dedupe": f"d{n}",
        "kind": "sms",
        "direction": "in",
        "sender_number": "+15551230001",
        "sender_name": "Ann",
        "body": f"message {n}",
        "sent_at": 1_700_000_000_000 + n * 1000,
    }
    msg.update(over)
    return msg


def _key():
    return "k-" + uuid.uuid4().hex


# -- store core -------------------------------------------------------------


def test_store_is_assembled_from_mixins(store):
    from server.store import Store, StoreBase, discover_mixins
    from server.store_parts.imports import ImportsMixin

    assert ImportsMixin in discover_mixins()
    assert isinstance(store, Store)
    assert issubclass(Store, ImportsMixin) and issubclass(Store, StoreBase)
    for mixin in discover_mixins():
        assert mixin.__name__.endswith("Mixin")
        assert issubclass(Store, mixin)


def test_new_mixin_file_is_discovered(tmp_path, monkeypatch):
    from server import store as store_mod
    from server import store_parts

    (tmp_path / "extra_part.py").write_text(
        "class Helper:\n    pass\n\n"
        "class ExtraMixin:\n    def extra(self):\n        return 'extra'\n"
    )
    (tmp_path / "_private.py").write_text("class HiddenMixin:\n    pass\n")
    monkeypatch.setattr(store_parts, "__path__", [*store_parts.__path__, str(tmp_path)])
    try:
        cls = store_mod.build_store_class()
        names = [m.__name__ for m in cls.__mro__]
        assert "ExtraMixin" in names and "ImportsMixin" in names
        assert "Helper" not in names and "HiddenMixin" not in names
        assert cls(None, None).extra() == "extra"
    finally:
        sys.modules.pop("server.store_parts.extra_part", None)


def test_duplicate_method_names_are_refused(tmp_path, monkeypatch):
    from server import store as store_mod
    from server import store_parts

    (tmp_path / "clash_part.py").write_text(
        "class ClashMixin:\n    def create_import(self, filename, size):\n        return 0\n"
    )
    monkeypatch.setattr(store_parts, "__path__", [*store_parts.__path__, str(tmp_path)])
    try:
        with pytest.raises(store_mod.StoreError, match="create_import"):
            store_mod.build_store_class()
    finally:
        sys.modules.pop("server.store_parts.clash_part", None)


def test_open_store_needs_a_database_url():
    from server.store import StoreError, open_store

    with pytest.raises(StoreError):
        open_store(SimpleNamespace(database_url=""))


def test_schema_is_idempotent_and_complete(store):
    store.apply_schema()
    store.apply_schema()
    assert store.ping()
    with store.conn() as c, c.cursor() as cur:
        cur.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = current_schema() AND table_name LIKE 'tt\\_%'"
        )
        tables = {r[0] for r in cur.fetchall()}
        cur.execute(
            "SELECT indexname FROM pg_indexes "
            "WHERE schemaname = current_schema() AND tablename = 'tt_messages'"
        )
        indexes = {r[0] for r in cur.fetchall()}
    assert tables == {
        "tt_imports",
        "tt_threads",
        "tt_messages",
        "tt_attachments",
        "tt_shares",
        "tt_import_threads",
    }
    assert "tt_messages_thread_sent_idx" in indexes
    assert "tt_messages_thread_dedupe_key" in indexes
    assert indexes & {"tt_messages_body_fts_idx", "tt_messages_body_trgm_idx"}


def test_conn_rolls_back_on_error(store):
    with pytest.raises(RuntimeError):
        with store.conn() as c, c.cursor() as cur:
            cur.execute("INSERT INTO tt_imports (filename) VALUES ('rolled-back.xml')")
            raise RuntimeError("boom")
    assert all(i["filename"] != "rolled-back.xml" for i in store.list_imports())


def test_transaction_groups_calls_and_rolls_back(store):
    key = _key()
    with pytest.raises(RuntimeError):
        with store.transaction():
            tid = store.upsert_thread(key, ["+15550000001"], "Rolled", False)
            assert store.add_message(tid, _msg(1), None) is not None
            raise RuntimeError("boom")
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT count(*) FROM tt_threads WHERE key = %s", (key,))
        assert cur.fetchone()[0] == 0

    with store.transaction():
        tid = store.upsert_thread(key, ["+15550000001"], "Kept", False)
        store.add_message(tid, _msg(1), None)
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT count(*) FROM tt_messages WHERE thread_id = %s", (tid,))
        assert cur.fetchone()[0] == 1


def test_pool_serves_more_threads_than_connections(store):
    errors = []

    def work():
        try:
            for _ in range(5):
                assert store.ping()
        except Exception as e:  # pragma: no cover - reported below
            errors.append(e)

    threads = [threading.Thread(target=work) for _ in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert store.pool._open <= store.pool.max_size


def test_pool_replaces_a_dead_connection(store):
    with store.conn() as c:
        pass
    c.close()  # the connection now sitting idle in the pool is dead
    assert store.ping()


# -- imports ------------------------------------------------------------------


def test_import_lifecycle(store):
    iid = store.create_import("sms-20260101.xml", 123456)
    row = store.get_import(iid)
    assert row["filename"] == "sms-20260101.xml"
    assert row["size_bytes"] == 123456
    assert row["status"] == "uploaded"
    assert row["claimed_count"] is None
    assert (row["sms_count"], row["mms_count"], row["attachment_count"], row["new_messages"]) == (0, 0, 0, 0)
    assert isinstance(row["created_at"], str) and row["finished_at"] is None
    assert row["threads"] == []

    assert store.update_import(iid, status="importing", claimed_count=10) is True
    assert store.get_import(iid)["finished_at"] is None
    store.update_import(iid, status="done", sms_count=7, mms_count=3, attachment_count=2, new_messages=10)
    row = store.get_import(iid)
    assert row["status"] == "done" and row["claimed_count"] == 10
    assert (row["sms_count"], row["mms_count"], row["attachment_count"], row["new_messages"]) == (7, 3, 2, 10)
    assert row["finished_at"] is not None

    failed = store.create_import("bad.xml", 1)
    store.update_import(failed, status="failed", error="not a backup\x00 file")
    row = store.get_import(failed)
    assert row["status"] == "failed" and row["error"] == "not a backup file"
    assert row["finished_at"] is not None

    ids = [i["id"] for i in store.list_imports()]
    assert ids.index(failed) < ids.index(iid)  # newest first
    assert "threads" not in store.list_imports()[0]


def test_update_import_rejects_bad_input(store):
    iid = store.create_import("x.xml", 1)
    with pytest.raises(ValueError):
        store.update_import(iid, status="finished")
    with pytest.raises(ValueError):
        store.update_import(iid, created_at="2020-01-01")
    with pytest.raises(ValueError):
        store.update_import(iid, **{"status = 'done' --": 1})
    assert store.update_import(iid) is True
    assert store.update_import(-1, status="done") is False
    assert store.update_import(-1) is False
    assert store.get_import(-1) is None


def test_upsert_thread(store):
    key = _key()
    tid = store.upsert_thread(key, ["+15551230001"], "Ann", False)
    assert store.upsert_thread(key, ["+15551230001", "+15551230002"], "Ann Lee", True) == tid
    assert store.upsert_thread(key, ["+15551230001", "+15551230002"], "", True) == tid
    with store.conn() as c, c.cursor() as cur:
        cur.execute("UPDATE tt_threads SET custom_name = 'Mine' WHERE id = %s", (tid,))
    assert store.upsert_thread(key, ["+15551230001", "+15551230002"], "Ann L", True) == tid
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT name, custom_name, numbers, is_group FROM tt_threads WHERE id = %s", (tid,))
        assert cur.fetchone() == ("Ann L", "Mine", ["+15551230001", "+15551230002"], True)
    assert store.upsert_thread(_key(), [], "Other", False) != tid


def test_add_message_dedupes_per_thread(store):
    iid = store.create_import("a.xml", 1)
    t1 = store.upsert_thread(_key(), ["+15551230001"], "Ann", False)
    t2 = store.upsert_thread(_key(), ["+15551230002"], "Bob", False)

    m1 = store.add_message(t1, _msg(1, body="hi \U0001f600 it's <me> & you"), iid)
    assert isinstance(m1, int)
    assert store.add_message(t1, _msg(1, body="changed"), iid) is None
    assert isinstance(store.add_message(t2, _msg(1), iid), int)  # same key, other thread
    m2 = store.add_message(
        t1, _msg(2, kind="mms", direction="out", sender_number=None, sender_name=None, body=None), iid
    )
    m3 = store.add_message(t1, _msg(3, body="nul\x00byte"), None)

    with store.conn() as c, c.cursor() as cur:
        cur.execute(
            "SELECT id, kind, direction, sender_number, sender_name, body, sent_at, import_id "
            "FROM tt_messages WHERE thread_id = %s ORDER BY sent_at, id",
            (t1,),
        )
        rows = cur.fetchall()
    assert rows == [
        (m1, "sms", "in", "+15551230001", "Ann", "hi \U0001f600 it's <me> & you", 1_700_000_001_000, iid),
        (m2, "mms", "out", None, None, "", 1_700_000_002_000, iid),
        (m3, "sms", "in", "+15551230001", "Ann", "nulbyte", 1_700_000_003_000, None),
    ]


def test_add_message_rejects_bad_kind_and_direction(store):
    import psycopg

    tid = store.upsert_thread(_key(), [], "Checks", False)
    with pytest.raises(psycopg.errors.CheckViolation):
        store.add_message(tid, _msg(1, kind="rcs"), None)
    with pytest.raises(psycopg.errors.CheckViolation):
        store.add_message(tid, _msg(2, direction="sideways"), None)
    assert store.add_message(tid, _msg(3), None) is not None  # pool still healthy


def test_attachments_and_thread_stats(store):
    tid = store.upsert_thread(_key(), ["+15551230001"], "Ann", False)
    assert store.refresh_thread_stats(tid) is True
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT message_count, first_at, last_at, media_bytes FROM tt_threads WHERE id = %s", (tid,))
        assert cur.fetchone() == (0, None, None, 0)

    m1 = store.add_message(tid, _msg(5, kind="mms"), None)
    m2 = store.add_message(tid, _msg(2), None)
    store.add_message(tid, _msg(9), None)
    a1 = store.add_attachment(m1, 0, "image/jpeg", "IMG_1.jpg", "media/1/a.jpg", 1000)
    a2 = store.add_attachment(m1, 1, "video/mp4", None, "media/1/b.mp4", 5_000_000_000)
    store.add_attachment(m2, 0, None, "note.bin", "media/1/c.bin", 24)
    assert a1 != a2
    # A retried import rewrites the same slot instead of adding a row.
    assert store.add_attachment(m1, 0, "image/jpeg", "IMG_1.jpg", "media/1/a2.jpg", 1500) == a1

    with store.conn() as c, c.cursor() as cur:
        cur.execute(
            "SELECT seq, content_type, filename, path, size_bytes FROM tt_attachments a "
            "JOIN tt_messages m ON m.id = a.message_id WHERE m.thread_id = %s ORDER BY m.id, seq",
            (tid,),
        )
        assert cur.fetchall() == [
            (0, "image/jpeg", "IMG_1.jpg", "media/1/a2.jpg", 1500),
            (1, "video/mp4", None, "media/1/b.mp4", 5_000_000_000),
            (0, "application/octet-stream", "note.bin", "media/1/c.bin", 24),
        ]

    store.refresh_thread_stats(tid)
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT message_count, first_at, last_at, media_bytes FROM tt_threads WHERE id = %s", (tid,))
        assert cur.fetchone() == (3, 1_700_000_002_000, 1_700_000_009_000, 5_000_001_524)
    assert store.refresh_thread_stats(-1) is False


def test_import_report_per_thread(store):
    iid = store.create_import("report.xml", 10)
    ann = store.upsert_thread(_key(), ["+15551230001"], "Ann", False)
    grp = store.upsert_thread(_key(), ["+15551230001", "+15551230002"], "Ann, Bob", True)
    with store.conn() as c, c.cursor() as cur:
        cur.execute("UPDATE tt_threads SET custom_name = 'Family' WHERE id = %s", (grp,))

    store.set_import_thread_counts(iid, ann, 1, 0, 0, 1)
    store.set_import_thread_counts(iid, ann, 4, 1, 2, 5)  # replaces
    store.set_import_thread_counts(iid, grp, 10, 20, 7, 0)

    report = store.get_import(iid)["threads"]
    assert report == [
        {
            "thread_id": grp,
            "name": "Family",
            "numbers": ["+15551230001", "+15551230002"],
            "is_group": True,
            "sms": 10,
            "mms": 20,
            "attachments": 7,
            "new_messages": 0,
        },
        {
            "thread_id": ann,
            "name": "Ann",
            "numbers": ["+15551230001"],
            "is_group": False,
            "sms": 4,
            "mms": 1,
            "attachments": 2,
            "new_messages": 5,
        },
    ]
    other = store.create_import("other.xml", 1)
    assert store.get_import(other)["threads"] == []


def test_second_backup_adds_only_new_messages(store):
    tid = store.upsert_thread(_key(), ["+15551230001"], "Ann", False)
    first = store.create_import("jan.xml", 1)
    added = [store.add_message(tid, _msg(n), first) for n in range(5)]
    assert all(added)

    second = store.create_import("feb.xml", 1)
    with store.transaction():
        added = [store.add_message(tid, _msg(n), second) for n in range(8)]
    new = [a for a in added if a is not None]
    assert added[:5] == [None] * 5 and len(new) == 3
    store.refresh_thread_stats(tid)
    store.set_import_thread_counts(second, tid, 8, 0, 0, len(new))
    with store.conn() as c, c.cursor() as cur:
        cur.execute("SELECT message_count FROM tt_threads WHERE id = %s", (tid,))
        assert cur.fetchone()[0] == 8
        cur.execute("SELECT count(*) FROM tt_messages WHERE import_id = %s", (second,))
        assert cur.fetchone()[0] == 3
    assert store.get_import(second)["threads"][0]["new_messages"] == 3


def test_cascades(store):
    iid = store.create_import("cascade.xml", 1)
    tid = store.upsert_thread(_key(), [], "Gone", False)
    mid = store.add_message(tid, _msg(1), iid)
    store.add_attachment(mid, 0, "image/png", "a.png", "media/x/a.png", 5)
    store.set_import_thread_counts(iid, tid, 1, 0, 1, 1)
    with store.conn() as c, c.cursor() as cur:
        cur.execute(
            "INSERT INTO tt_shares (thread_id, token_hash) VALUES (%s, %s)", (tid, uuid.uuid4().hex)
        )
        cur.execute("DELETE FROM tt_threads WHERE id = %s", (tid,))
        for table, col, val in (
            ("tt_messages", "thread_id", tid),
            ("tt_attachments", "message_id", mid),
            ("tt_shares", "thread_id", tid),
            ("tt_import_threads", "thread_id", tid),
        ):
            cur.execute(f"SELECT count(*) FROM {table} WHERE {col} = %s", (val,))
            assert cur.fetchone()[0] == 0, table
    assert store.get_import(iid)["threads"] == []

    # Deleting an import keeps its messages.
    tid = store.upsert_thread(_key(), [], "Stays", False)
    mid = store.add_message(tid, _msg(1), iid)
    with store.conn() as c, c.cursor() as cur:
        cur.execute("DELETE FROM tt_imports WHERE id = %s", (iid,))
        cur.execute("SELECT import_id FROM tt_messages WHERE id = %s", (mid,))
        assert cur.fetchone() == (None,)
