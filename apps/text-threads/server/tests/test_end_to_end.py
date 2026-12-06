"""End to end: the real app, a real Postgres, real HTTP, a generated backup.

Set TT_TEST_DATABASE_URL to run; skipped otherwise, except the start-up check, which
needs no database. The run works in its own schema (dropped at the end) and its own
temp data folder, so any database will do.

    TT_TEST_DATABASE_URL=postgresql://... python3 -m pytest server/tests/test_end_to_end.py -q

What it walks through, the way Brett will:

1. A backup made by make_backup.py (SMS, group MMS, RCS-style rows, emoji written
   as entities, attachments) is uploaded in chunks. One chunk is cut off halfway
   (the connection drops); the upload is resumed with the same fingerprint, the
   server reports what it already has, and only the missing chunks are sent.
2. The import runs; its report must count every SMS and every MMS/RCS row, match
   the count="" the file claims, and match per thread.
3. A thread pages through all its messages in order, backwards and forwards, with
   the right text, and every attachment is served byte for byte (also as a Range).
4. A longer backup of the same phone adds only the new messages; a backup that
   claims more than it holds shows the shortfall.
5. A share link opens that one conversation signed out, cannot reach another
   thread's media, and answers 404 once revoked or expired. The admin API stays
   closed to the signed-out visitor.

Sizes can be raised for a load run: TT_E2E_SMS, TT_E2E_MMS, TT_E2E_THREADS,
TT_E2E_ATTACHMENT_KB, TT_E2E_CHUNK_BYTES.

The app is imported inside the fixtures only, so this file loads on its own.
"""

from __future__ import annotations

import os
import socket
import sys
import threading
import time
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

TESTS_DIR = Path(__file__).resolve().parent
APP_DIR = TESTS_DIR.parents[1]
for p in (str(APP_DIR), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import make_backup as mb  # noqa: E402  (standard library only)

DB_URL = os.environ.get("TT_TEST_DATABASE_URL")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name) or default)
    except ValueError:
        return default


SMS = _env_int("TT_E2E_SMS", 600)
MMS = _env_int("TT_E2E_MMS", 120)
THREADS = _env_int("TT_E2E_THREADS", 6)
ATTACHMENT_KB = _env_int("TT_E2E_ATTACHMENT_KB", 24)
CHUNK_BYTES = _env_int("TT_E2E_CHUNK_BYTES", 64 * 1024)
MORE_SMS, MORE_MMS = 75, 18  # what the "newer backup" adds
LIE = 9
ADMIN_TOKEN = "e2e-" + uuid.uuid4().hex + uuid.uuid4().hex
IMPORT_TIMEOUT = 300.0
PAGE = 7


# -- server ---------------------------------------------------------------------


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _url_with_schema(url: str, schema: str) -> str:
    import psycopg

    return psycopg.conninfo.make_conninfo(url, options=f"-c search_path={schema},public")


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    """The real app (config, store, every router) under uvicorn on a free local port."""
    if not DB_URL:
        pytest.skip("TT_TEST_DATABASE_URL is not set")
    import psycopg
    import uvicorn

    from server.config import Config
    from server.main import create_app
    from server.store import open_store

    saved = {k: os.environ.get(k) for k in ("TT_ADMIN_TOKEN", "TT_DEV_ADMIN", "TT_TRUST_WALL", "TT_SHARE_SECRET")}
    os.environ["TT_ADMIN_TOKEN"] = ADMIN_TOKEN
    os.environ.pop("TT_DEV_ADMIN", None)  # admin only by token: nobody else is let in
    os.environ.pop("TT_TRUST_WALL", None)
    os.environ["TT_SHARE_SECRET"] = uuid.uuid4().hex + uuid.uuid4().hex

    schema = "tt_e2e_" + uuid.uuid4().hex[:12]
    with psycopg.connect(DB_URL, autocommit=True) as c:
        c.execute(f"CREATE SCHEMA {schema}")

    root = tmp_path_factory.mktemp("tt-e2e")
    dist = root / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>Text Threads</title><div id=root></div>")
    port = _free_port()
    base = f"http://127.0.0.1:{port}"
    config = Config.from_env({  # the same variables the container gets
        "TT_DATA_DIR": str(root / "data"),
        "TT_DATABASE_URL": _url_with_schema(DB_URL, schema),
        "TT_PUBLIC_URL": base,
        "TT_CHUNK_BYTES": str(CHUNK_BYTES),
    })
    config.ensure_dirs()
    store = open_store(config, pool_size=6)
    app = create_app(config=config, store=store, dist=dist)
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="on"))
    runner = threading.Thread(target=srv.run, name="tt-e2e-uvicorn", daemon=True)
    runner.start()
    deadline = time.monotonic() + 20
    while not srv.started:
        if time.monotonic() > deadline or not runner.is_alive():
            raise RuntimeError("the app did not start")
        time.sleep(0.05)
    try:
        yield SimpleNamespace(base=base, port=port, config=config, store=store, root=root)
    finally:
        srv.should_exit = True
        runner.join(timeout=20)
        try:
            store.close()  # the lifespan already closed it; a second close is harmless
        except Exception:
            pass
        with psycopg.connect(DB_URL, autocommit=True) as c:
            c.execute(f"DROP SCHEMA IF EXISTS {schema} CASCADE")
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


@pytest.fixture(scope="module")
def admin(server):
    import httpx

    with httpx.Client(base_url=server.base, headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}, timeout=60) as c:
        yield c


@pytest.fixture(scope="module")
def anon(server):
    """A visitor who is not signed in: no token, no cookies from the admin."""
    import httpx

    with httpx.Client(base_url=server.base, timeout=60) as c:
        yield c


def test_app_boots_from_environment(tmp_path, monkeypatch):
    """`uvicorn server.main:app` builds the app from the environment alone (no database needed for this check)."""
    from fastapi.testclient import TestClient

    from server.main import create_app

    monkeypatch.setenv("TT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TT_DATABASE_URL", "postgresql://unused@127.0.0.1:1/none")
    monkeypatch.setenv("TT_PUBLIC_URL", "https://johnny.example.test/")
    app = create_app(store=SimpleNamespace(), dist=tmp_path)  # config=None: read the way production reads it
    cfg = app.state.ctx.config
    assert str(cfg.data_dir) == str((tmp_path / "data").resolve())
    assert cfg.public_url == "https://johnny.example.test"
    with TestClient(app) as c:
        health = c.get("/api/health").json()
    assert health["ok"] is True
    assert {"uploads", "imports", "threads", "shares", "public"} <= set(health["routers"])


# -- helpers --------------------------------------------------------------------


def _ok(r, status: int = 200):
    assert r.status_code == status, f"{r.request.method} {r.request.url} -> {r.status_code}: {r.text[:500]}"
    return r.json() if r.headers.get("content-type", "").startswith("application/json") else r


def _chunk(path: Path, n: int, size: int) -> bytes:
    with open(path, "rb") as f:
        f.seek(n * size)
        return f.read(size)


def _drop_chunk(server, upload_id: str, n: int, data: bytes) -> None:
    """Send half of chunk ``n`` with the full Content-Length, then cut the connection."""
    head = (
        f"PUT /api/uploads/{upload_id}/chunks/{n} HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{server.port}\r\n"
        f"Authorization: Bearer {ADMIN_TOKEN}\r\n"
        "Content-Type: application/octet-stream\r\n"
        f"Content-Length: {len(data)}\r\n\r\n"
    ).encode()
    with socket.create_connection(("127.0.0.1", server.port), timeout=10) as s:
        s.sendall(head + data[: len(data) // 2])
        time.sleep(0.2)
        s.shutdown(socket.SHUT_RDWR)


def upload(admin, server, path: Path, drop_at: int | None = None) -> int:
    """Upload ``path`` in chunks and complete it; with ``drop_at``, that chunk's connection drops and the
    upload is resumed the way the web client does it. Returns the import id."""
    size = path.stat().st_size
    fingerprint = f"{path.name}-{size}-{uuid.uuid4().hex}"
    start = {"filename": path.name, "size": size, "fingerprint": fingerprint}
    up = _ok(admin.post("/api/uploads", json=start))
    uid, chunk, total = up["id"], up["chunkBytes"], up["totalChunks"]
    assert chunk == CHUNK_BYTES and total == -(-size // chunk) and up["received"] == []

    stop = total if drop_at is None else drop_at
    for n in range(stop):
        _ok(admin.put(f"/api/uploads/{uid}/chunks/{n}", content=_chunk(path, n, chunk)))

    if drop_at is not None:
        assert 0 < drop_at < total - 1, "the test file must be several chunks long"
        _drop_chunk(server, uid, drop_at, _chunk(path, drop_at, chunk))
        # Completing with a chunk missing is refused and changes nothing.
        r = admin.post(f"/api/uploads/{uid}/complete")
        assert r.status_code == 409, r.text
        # Resume: same file, same fingerprint -> same upload, with exactly what arrived whole.
        again = _ok(admin.post("/api/uploads", json=start))
        assert again["id"] == uid
        assert again["received"] == list(range(drop_at)), "a half-sent chunk must not count"
        for n in range(total):
            if n not in again["received"]:
                _ok(admin.put(f"/api/uploads/{uid}/chunks/{n}", content=_chunk(path, n, chunk)))
        # Sending a chunk twice is harmless.
        _ok(admin.put(f"/api/uploads/{uid}/chunks/0", content=_chunk(path, 0, chunk)))

    state = _ok(admin.get(f"/api/uploads/{uid}"))
    assert state["received"] == list(range(total))
    done = _ok(admin.post(f"/api/uploads/{uid}/complete"))
    return int(done["importId"])


def wait_import(admin, import_id: int) -> dict:
    deadline = time.monotonic() + IMPORT_TIMEOUT
    while True:
        rep = _ok(admin.get(f"/api/imports/{import_id}"))
        if rep["status"] in ("done", "failed"):
            return rep
        assert time.monotonic() < deadline, f"import {import_id} still {rep['status']} after {IMPORT_TIMEOUT}s"
        time.sleep(0.25)


def key_of(numbers) -> tuple:
    return tuple(sorted(numbers))


def expected_message(date: int) -> dict:
    """What the viewer must show for the row written at ``date``."""
    slot = (date - mb.BASE_MS) // mb.STEP_MS
    i, odd = divmod(slot, 2)
    if odd:
        return {"kind": "mms", "index": i, "body": mb.mms_text(i), "out": mb.mms_outgoing(i)}
    return {"kind": "sms", "index": i, "body": mb.sms_body(i), "out": mb.sms_outgoing(i)}


def all_messages(client, prefix: str) -> list:
    """Every message of a thread, walking back from the newest page with before=."""
    page = _ok(client.get(f"{prefix}/messages", params={"limit": PAGE}))
    assert page["hasMoreAfter"] is False
    out = list(page["messages"])
    while page["hasMoreBefore"]:
        assert out, "hasMoreBefore on an empty page"
        page = _ok(client.get(f"{prefix}/messages", params={"limit": PAGE, "before": out[0]["id"]}))
        assert page["messages"], "hasMoreBefore promised older messages"
        assert page["hasMoreAfter"] is True
        out = page["messages"] + out
    return out


def threads_by_key(admin) -> dict:
    return {key_of(t["numbers"]): t for t in _ok(admin.get("/api/threads"))}


# -- the walk -------------------------------------------------------------------


@pytest.fixture(scope="module")
def first(server, admin):
    s = mb.write_backup(server.root / "backup-1.xml", SMS, MMS, THREADS, ATTACHMENT_KB)
    import_id = upload(admin, server, s.path, drop_at=2)
    return SimpleNamespace(summary=s, import_id=import_id, report=wait_import(admin, import_id))


@pytest.fixture(scope="module")
def picked(first, admin):
    """Thread A: the one-to-one thread with the most attachments. Thread B: another thread with attachments."""
    s = first.summary
    with_media = sorted((t for t in s.threads.values() if t.attachments), key=lambda t: -t.attachments)
    a = next(t for t in with_media if not t.spec.is_group)
    b = next(t for t in with_media if t is not a)
    live = threads_by_key(admin)
    return SimpleNamespace(a=a, b=b, a_api=live[key_of(a.spec.numbers)], b_api=live[key_of(b.spec.numbers)])


def test_report_counts_every_message(first):
    s, rep = first.summary, first.report
    assert rep["status"] == "done", rep.get("error")
    assert rep["error"] is None
    assert rep["claimedCount"] == s.claimed == s.sms + s.mms
    assert rep["smsCount"] == s.sms
    assert rep["mmsCount"] == s.mms, "MMS and RCS rows are counted together"
    assert s.rcs > 0
    assert rep["attachmentCount"] == s.attachments
    assert rep["newMessages"] == s.messages
    assert rep["missing"] == 0
    assert rep["totals"]["messages"] == s.messages and rep["totals"]["missing"] == 0
    assert rep["totals"]["threads"] == len(s.threads)


def test_report_per_thread(first):
    s, rep = first.summary, first.report
    got = {key_of(t["numbers"]): t for t in rep["threads"]}
    assert set(got) == set(s.threads), "one thread per set of participants, one-to-one and group"
    for key, want in s.threads.items():
        t = got[key]
        assert (t["sms"], t["mms"], t["attachments"]) == (want.sms, want.mms, want.attachments), key
        assert t["isGroup"] is want.spec.is_group, key
        assert t["newMessages"] == want.sms + want.mms
    assert sum(t["sms"] for t in rep["threads"]) == s.sms
    assert sum(t["mms"] for t in rep["threads"]) == s.mms


def test_thread_list_names_and_counts(first, admin):
    live = threads_by_key(admin)
    assert set(live) == set(first.summary.threads)
    for key, want in first.summary.threads.items():
        t = live[key]
        assert t["messageCount"] == len(want.dates)
        assert t["firstAt"] == want.dates[0] and t["lastAt"] == want.dates[-1]
        assert t["isGroup"] is want.spec.is_group
        assert t["name"] and t["name"] != "(Unknown)"
        if want.spec.names[0] and not want.spec.is_group:
            assert t["name"] == want.spec.names[0], "contact names are used when the backup has them"
        if want.attachments:
            assert t["mediaBytes"] >= want.attachments * ATTACHMENT_KB * 1024


def test_thread_pages_in_order(first, picked, admin):
    a = picked.a
    msgs = all_messages(admin, f"/api/threads/{picked.a_api['id']}")
    assert [m["sentAt"] for m in msgs] == a.dates
    assert len({m["id"] for m in msgs}) == len(msgs)
    for m in msgs:
        want = expected_message(m["sentAt"])
        assert m["kind"] == want["kind"]
        assert m["body"] == want["body"], "entities, emoji and newlines decode to the original text"
        assert m["direction"] == ("out" if want["out"] else "in")

    # Forward from the oldest message gives the same sequence.
    oldest = msgs[0]
    forward = [oldest]
    page = {"hasMoreAfter": True}
    while page["hasMoreAfter"]:
        page = _ok(admin.get(f"/api/threads/{picked.a_api['id']}/messages",
                             params={"limit": PAGE, "after": forward[-1]["id"]}))
        if not page["messages"]:
            break
        forward += page["messages"]
    assert [m["id"] for m in forward] == [m["id"] for m in msgs]

    # Jump to a date: the page around a message's time contains it.
    mid = msgs[len(msgs) // 2]
    around = _ok(admin.get(f"/api/threads/{picked.a_api['id']}/messages",
                           params={"limit": PAGE, "around": mid["sentAt"]}))
    assert mid["id"] in [m["id"] for m in around["messages"]]

    # Search inside the thread finds an emoji message.
    sms_in_a = [m for m in msgs if m["kind"] == "sms"]
    target = sms_in_a[len(sms_in_a) // 2]
    found = _ok(admin.get(f"/api/threads/{picked.a_api['id']}/search", params={"q": target["body"].split(":")[0]}))
    assert target["id"] in [m["id"] for m in found["messages"]]


def test_group_thread_senders(first, admin):
    groups = [t for t in first.summary.threads.values() if t.spec.is_group]
    if not groups:
        pytest.skip("no group thread at this size")
    g = groups[0]
    tid = threads_by_key(admin)[key_of(g.spec.numbers)]["id"]
    msgs = all_messages(admin, f"/api/threads/{tid}")
    assert [m["sentAt"] for m in msgs] == g.dates
    for m in msgs:
        want = expected_message(m["sentAt"])
        assert want["kind"] == "mms"
        if not want["out"]:
            sender = g.spec.numbers[want["index"] % len(g.spec.numbers)]
            assert m["senderNumber"] == sender, "a group message names who sent it"


def test_attachments_served(first, picked, admin):
    tid = picked.a_api["id"]
    msgs = all_messages(admin, f"/api/threads/{tid}")
    seen = 0
    for m in msgs:
        want = expected_message(m["sentAt"])
        if want["kind"] != "mms" or not mb.has_attachment(want["index"], ATTACHMENT_KB):
            assert m["attachments"] == [], "smil and text parts are not attachments"
            continue
        j = want["index"]
        assert len(m["attachments"]) == 1
        att = m["attachments"][0]
        assert att["contentType"] == mb.attachment_meta(j)[0]
        assert att["size"] == ATTACHMENT_KB * 1024
        r = admin.get(f"/api/threads/{tid}/media/{att['id']}")
        assert r.status_code == 200
        assert r.content == mb.attachment_bytes(j, ATTACHMENT_KB)
        assert r.headers["content-type"].startswith(att["contentType"])
        seen += 1
    assert seen == picked.a.attachments

    # Video seeking needs Range.
    att = next(m["attachments"][0] for m in msgs if m["attachments"])
    r = admin.get(f"/api/threads/{tid}/media/{att['id']}", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and len(r.content) == 10
    # Another thread's attachment through this thread's URL is not found.
    b_msgs = all_messages(admin, f"/api/threads/{picked.b_api['id']}")
    b_att = next(m["attachments"][0] for m in b_msgs if m["attachments"])
    assert admin.get(f"/api/threads/{tid}/media/{b_att['id']}").status_code == 404


@pytest.fixture(scope="module")
def second(first, picked, server, admin):
    """A newer backup of the same phone: the same rows plus more."""
    s = mb.write_backup(server.root / "backup-2.xml", SMS + MORE_SMS, MMS + MORE_MMS, THREADS, ATTACHMENT_KB)
    import_id = upload(admin, server, s.path)
    return SimpleNamespace(summary=s, import_id=import_id, report=wait_import(admin, import_id))


def test_reimport_adds_only_new_messages(first, second, admin):
    old, new, rep = first.summary, second.summary, second.report
    assert rep["status"] == "done", rep.get("error")
    assert rep["smsCount"] == new.sms and rep["mmsCount"] == new.mms, "the report counts what the file holds"
    assert rep["missing"] == 0
    assert rep["newMessages"] == new.messages - old.messages == MORE_SMS + MORE_MMS
    per = {key_of(t["numbers"]): t for t in rep["threads"]}
    for key, want in new.threads.items():
        assert per[key]["newMessages"] == len(want.dates) - len(old.threads[key].dates), key

    live = threads_by_key(admin)
    assert set(live) == set(new.threads), "no thread is created twice"
    for key, want in new.threads.items():
        t = live[key]
        assert t["messageCount"] == len(want.dates), key
        msgs = all_messages(admin, f"/api/threads/{t['id']}")
        assert [m["sentAt"] for m in msgs] == want.dates, f"{key}: no duplicates, nothing lost"

    listed = {i["id"]: i for i in _ok(admin.get("/api/imports"))}
    assert {first.import_id, second.import_id} <= set(listed)


def test_short_backup_shows_missing(second, server, admin):
    s = mb.write_backup(server.root / "backup-3.xml", SMS + MORE_SMS, MMS + MORE_MMS, THREADS, ATTACHMENT_KB, lie=LIE)
    rep = wait_import(admin, upload(admin, server, s.path))
    assert rep["status"] == "done"
    assert rep["claimedCount"] == s.messages + LIE
    assert rep["smsCount"] + rep["mmsCount"] == s.messages
    assert rep["missing"] == LIE and rep["totals"]["missing"] == LIE
    assert rep["newMessages"] == 0


def test_signed_out_cannot_use_admin(first, picked, anon):
    tid = picked.a_api["id"]
    for path in ("/api/threads", f"/api/threads/{tid}", f"/api/threads/{tid}/messages", "/api/imports",
                 "/api/shares", f"/api/imports/{first.import_id}"):
        assert anon.get(path).status_code == 401, path
    assert anon.post("/api/uploads", json={"filename": "x.xml", "size": 10, "fingerprint": "f"}).status_code == 401
    assert anon.post(f"/api/threads/{tid}/shares", json={}).status_code == 401
    assert anon.delete(f"/api/threads/{tid}").status_code == 401


def _share(admin, tid, **body) -> dict:
    out = _ok(admin.post(f"/api/threads/{tid}/shares", json=body), 201)
    assert len(out["token"]) >= 32
    return out


def test_share_link_opens_one_conversation(first, second, picked, admin, anon, server):
    a, a_id = picked.a, picked.a_api["id"]
    link = _share(admin, a_id)
    assert link["url"] == f"{server.base}/s/{link['token']}"
    t = link["token"]

    head = anon.get(f"/api/share/{t}")
    meta = _ok(head)
    assert head.headers["x-robots-tag"] == "noindex, nofollow"
    assert meta["needsPasscode"] is False
    assert meta["thread"]["messageCount"] == len(second.summary.threads[key_of(a.spec.numbers)].dates)
    assert "numbers" not in meta["thread"] and "id" not in meta["thread"], "no thread id or numbers leak"

    page = anon.get(f"/s/{t}")
    assert page.status_code == 200 and "text/html" in page.headers["content-type"]
    assert page.headers["x-robots-tag"] == "noindex, nofollow"

    msgs = all_messages(anon, f"/api/share/{t}")
    assert [m["sentAt"] for m in msgs] == second.summary.threads[key_of(a.spec.numbers)].dates
    with_media = [m for m in msgs if m["attachments"]]
    assert with_media
    att = with_media[0]["attachments"][0]
    j = expected_message(with_media[0]["sentAt"])["index"]
    r = anon.get(f"/api/share/{t}/media/{att['id']}")
    assert r.status_code == 200 and r.content == mb.attachment_bytes(j, ATTACHMENT_KB)

    # Another thread's media, and the admin media route, are out of reach.
    b_msgs = all_messages(admin, f"/api/threads/{picked.b_api['id']}")
    b_att = next(m["attachments"][0] for m in b_msgs if m["attachments"])
    assert anon.get(f"/api/share/{t}/media/{b_att['id']}").status_code == 404
    assert anon.get(f"/api/threads/{picked.b_api['id']}/media/{b_att['id']}").status_code == 401
    assert anon.get(f"/api/threads/{a_id}/media/{att['id']}").status_code == 401

    # A made-up token is a 404, like any dead link.
    assert anon.get(f"/api/share/{uuid.uuid4().hex}{uuid.uuid4().hex}").status_code == 404


def test_revoked_link_is_404(picked, admin, anon):
    a_id = picked.a_api["id"]
    link = _share(admin, a_id)
    t = link["token"]
    msgs = _ok(anon.get(f"/api/share/{t}/messages", params={"limit": PAGE}))["messages"]
    att = next((m["attachments"][0] for m in msgs if m["attachments"]), None)
    _ok(admin.delete(f"/api/shares/{link['id']}"))
    assert anon.get(f"/api/share/{t}").status_code == 404
    assert anon.get(f"/api/share/{t}/messages").status_code == 404
    if att:
        assert anon.get(f"/api/share/{t}/media/{att['id']}").status_code == 404
    state = {s["id"]: s["state"] for s in _ok(admin.get("/api/shares"))}
    assert state[link["id"]] == "revoked"


def test_new_link_replaces_the_old_one(picked, admin, anon):
    a_id = picked.a_api["id"]
    old = _share(admin, a_id)
    new = _share(admin, a_id)
    assert anon.get(f"/api/share/{old['token']}").status_code == 404
    assert anon.get(f"/api/share/{new['token']}").status_code == 200
    _ok(admin.delete(f"/api/shares/{new['id']}"))


def test_expired_link_is_404(picked, admin, anon):
    b_id = picked.b_api["id"]
    expires = int(time.time() * 1000) + 3000
    link = _share(admin, b_id, expiresAt=expires)
    t = link["token"]
    assert anon.get(f"/api/share/{t}").status_code == 200
    time.sleep(max(0.0, expires / 1000 - time.time()) + 0.5)
    assert anon.get(f"/api/share/{t}").status_code == 404
    assert anon.get(f"/api/share/{t}/messages").status_code == 404
    state = {s["id"]: s["state"] for s in _ok(admin.get("/api/shares"))}
    assert state[link["id"]] == "expired"


def test_passcode_link_stays_locked(picked, admin, anon):
    link = _share(admin, picked.b_api["id"], passcode="open sesame")
    t = link["token"]
    meta = _ok(anon.get(f"/api/share/{t}"))
    assert meta["needsPasscode"] is True
    assert anon.get(f"/api/share/{t}/messages").status_code == 401
    assert anon.post(f"/api/share/{t}/unlock", json={"passcode": "wrong"}).status_code in (401, 403)
    _ok(admin.delete(f"/api/shares/{link['id']}"))
