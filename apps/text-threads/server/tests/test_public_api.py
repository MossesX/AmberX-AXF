"""server/routers/public.py with a fake store, a fake server.sharing and a fake server.media:
python3 -m pytest apps/text-threads/server/tests/test_public_api.py"""
from __future__ import annotations

import hashlib
import hmac
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.responses import Response
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server.routers import public as public_router  # noqa: E402

OPEN = "open-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
LOCKED = "locked-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
REVOKED = "revoked-token-cccccccccccccccccccccccccccccccc"
EXPIRED = "expired-token-dddddddddddddddddddddddddddddddd"
ORPHAN = "orphan-token-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
SECRET = "test-secret"


def h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def make_fake_sharing() -> types.ModuleType:
    mod = types.ModuleType("server.sharing")
    mod.token_hash = h
    mod.is_live = lambda share, now=None: not share.get("revoked_at") and share.get("expires_at") != "past"
    mod.check_passcode = lambda p, stored: hmac.compare_digest(f"hash:{p}", stored)
    mod.sign_unlock = lambda th, secret: f"{th}.{hmac.new(secret.encode(), th.encode(), 'sha256').hexdigest()}"
    mod.verify_unlock = lambda value, th, secret: hmac.compare_digest(value, mod.sign_unlock(th, secret))
    mod.share_secret = lambda: SECRET
    return mod


def thread_row(id, name, numbers, **kw):
    row = {"id": id, "name": name, "custom_name": None, "display_name": name, "numbers": numbers,
           "is_group": False, "message_count": 2, "first_at": 1_700_000_000_000, "last_at": 1_700_000_900_000,
           "media_bytes": 99, "share": {"id": 1, "expires_at": None, "has_passcode": False}}
    row.update(kw)
    return row


def message_row(id, thread_id):
    return {"id": id, "thread_id": thread_id, "kind": "mms", "direction": "in", "sender_number": "+15550001111",
            "sender_name": "Johnny", "body": f"hi {id}", "sent_at": 1_700_000_000_000, "import_id": 3,
            "attachments": [{"id": 11, "message_id": id, "seq": 0, "content_type": "image/jpeg",
                             "filename": "a.jpg", "size_bytes": 2048, "path": "media/1/a.jpg"}]}


def share(id, thread_id, **kw):
    row = {"id": id, "thread_id": thread_id, "expires_at": None, "revoked_at": None, "created_at": "x",
           "has_passcode": False, "passcode_hash": None, "live": True}
    row.update(kw)
    return row


class FakeStore:
    def __init__(self) -> None:
        self.threads = {
            1: thread_row(1, "Johnny", ["+15550001111"]),
            2: thread_row(2, "Secret group", ["+15550002222", "+15550003333"], is_group=True),
        }
        self.shares = {
            h(OPEN): share(1, 1),
            h(LOCKED): share(2, 2, has_passcode=True, passcode_hash="hash:1234"),
            h(REVOKED): share(3, 1, revoked_at="2026-12-01T00:00:00+00:00", live=False),
            h(EXPIRED): share(4, 1, expires_at="past"),
            h(ORPHAN): share(5, 404),
        }
        self.attachments = {
            11: {"id": 11, "thread_id": 1, "path": "media/1/a.jpg", "content_type": "image/jpeg"},
            12: {"id": 12, "thread_id": 2, "path": "media/2/b.jpg", "content_type": "image/jpeg"},
            13: {"id": 13, "thread_id": 1, "path": "../../etc/passwd", "content_type": "text/plain"},
        }
        self.calls: list[tuple] = []

    def get_share_by_token_hash(self, th):
        self.calls.append(("get_share_by_token_hash", th))
        s = self.shares.get(th)
        return dict(s) if s else None

    def get_thread(self, id):
        return self.threads.get(id)

    def list_messages(self, thread_id, before=None, after=None, around=None, limit=100):
        self.calls.append(("list_messages", thread_id, before, after, around, limit))
        return {"messages": [message_row(100, thread_id)], "has_more_before": True, "has_more_after": False}

    def search_messages(self, thread_id, q, limit=50):
        self.calls.append(("search_messages", thread_id, q, limit))
        return [message_row(101, thread_id)]

    def get_attachment(self, id):
        return self.attachments.get(id)


class FakeMediaPathError(ValueError):
    pass


class FakeServed:
    def __init__(self, status, body, headers):
        self.status, self.body, self.headers = status, body, headers

    def response(self):
        return Response(self.body, status_code=self.status, headers=self.headers, media_type="image/jpeg")


def make_fake_media(calls: list) -> types.ModuleType:
    mod = types.ModuleType("server.media")
    data = b"0123456789"

    def open_range(data_dir, path, range_header):
        calls.append(("open_range", path, range_header))
        if ".." in path:
            raise FakeMediaPathError(path)
        if range_header == "bytes=2-5":
            return FakeServed(206, data[2:6], {"Content-Range": "bytes 2-5/10", "Accept-Ranges": "bytes"})
        return FakeServed(200, data, {"Accept-Ranges": "bytes"})

    mod.open_range = open_range
    mod.MediaPathError = FakeMediaPathError
    return mod


def admin_never(*_a, **_k):
    raise AssertionError("the public router must not use the admin dependency")


@pytest.fixture()
def world(monkeypatch, tmp_path):
    media_calls: list = []
    monkeypatch.setitem(sys.modules, "server.sharing", make_fake_sharing())
    monkeypatch.setitem(sys.modules, "server.media", make_fake_media(media_calls))
    store = FakeStore()
    ctx = SimpleNamespace(store=store, config=SimpleNamespace(data_dir=tmp_path), require_admin=admin_never)
    clock = [1000.0]
    limiter = public_router.AttemptLimiter(max_attempts=3, window=60, clock=lambda: clock[0])
    app = FastAPI()
    app.include_router(public_router.build_router(ctx, limiter=limiter))
    # https: the unlock cookie is Secure, so the client only sends it back over https.
    client = TestClient(app, base_url="https://testserver")
    return SimpleNamespace(client=client, store=store, media=media_calls, clock=clock, app=app)


def assert_private(r):
    assert r.headers["x-robots-tag"] == "noindex, nofollow"
    assert r.headers["cache-control"].startswith("private")


# ---- open share ---------------------------------------------------------------------------------------------------

def test_open_share_shows_only_the_public_thread_fields(world):
    r = world.client.get(f"/api/share/{OPEN}")
    assert r.status_code == 200
    assert_private(r)
    body = r.json()
    assert body == {"needsPasscode": False, "thread": {
        "name": "Johnny", "isGroup": False, "messageCount": 2, "firstAt": 1_700_000_000_000,
        "lastAt": 1_700_000_900_000}}
    assert "+1555" not in r.text and '"id"' not in r.text
    assert ("get_share_by_token_hash", h(OPEN)) in world.store.calls


def test_messages_and_search_use_the_share_thread_and_the_admin_shapes(world):
    r = world.client.get(f"/api/share/{OPEN}/messages", params={"before": 500, "limit": 20})
    assert r.status_code == 200
    assert_private(r)
    body = r.json()
    assert body["hasMoreBefore"] is True and body["hasMoreAfter"] is False
    assert body["messages"] == [{
        "id": 100, "kind": "mms", "direction": "in", "senderNumber": "+15550001111", "senderName": "Johnny",
        "body": "hi 100", "sentAt": 1_700_000_000_000,
        "attachments": [{"id": 11, "contentType": "image/jpeg", "filename": "a.jpg", "size": 2048}]}]
    assert ("list_messages", 1, 500, None, None, 20) in world.store.calls
    assert "path" not in r.text and "thread_id" not in r.text

    r = world.client.get(f"/api/share/{OPEN}/search", params={"q": "  hi "})
    assert r.status_code == 200
    assert_private(r)
    assert [m["id"] for m in r.json()["messages"]] == [101]
    assert ("search_messages", 1, "hi", 50) in world.store.calls
    assert world.client.get(f"/api/share/{OPEN}/search", params={"q": " "}).json() == {"messages": []}


def test_messages_refuse_two_anchors(world):
    r = world.client.get(f"/api/share/{OPEN}/messages", params={"before": 1, "after": 2})
    assert r.status_code == 422
    assert_private(r)


# ---- dead links -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("token", ["nope", REVOKED, EXPIRED, ORPHAN])
def test_unknown_revoked_expired_and_deleted_links_are_404_everywhere(world, token):
    for method, path in [("get", ""), ("post", "/unlock"), ("get", "/messages"), ("get", "/search?q=hi"),
                         ("get", "/media/11")]:
        kw = {"json": {"passcode": "1234"}} if method == "post" else {}
        r = getattr(world.client, method)(f"/api/share/{token}{path}", **kw)
        assert r.status_code == 404, (token, path, r.text)
        assert_private(r)
    assert not [c for c in world.store.calls if c[0] in ("list_messages", "search_messages")]
    assert world.media == []


def test_revoke_kills_the_link_at_once(world):
    assert world.client.get(f"/api/share/{OPEN}/messages").status_code == 200
    world.store.shares[h(OPEN)].update(revoked_at="now", live=False)
    assert world.client.get(f"/api/share/{OPEN}/messages").status_code == 404
    assert world.client.get(f"/api/share/{OPEN}").status_code == 404


def test_expiry_checked_by_sharing_even_when_the_store_says_live(world):
    world.store.shares[h(OPEN)].update(expires_at="past", live=True)
    assert world.client.get(f"/api/share/{OPEN}").status_code == 404


def test_no_admin_dependency_on_any_route(world):
    for route in world.app.routes:
        if getattr(route, "path", "").startswith("/api/share"):
            assert not route.dependencies


# ---- passcode -----------------------------------------------------------------------------------------------------

def test_locked_share_hides_the_thread_until_unlocked(world):
    r = world.client.get(f"/api/share/{LOCKED}")
    assert r.status_code == 200
    assert r.json() == {"needsPasscode": True, "thread": None}
    assert "Secret group" not in r.text
    for path in ("/messages", "/search?q=hi", "/media/12"):
        r = world.client.get(f"/api/share/{LOCKED}{path}")
        assert r.status_code == 401, path
        assert_private(r)
    assert world.media == []


def test_wrong_passcode_is_refused_and_sets_no_cookie(world):
    r = world.client.post(f"/api/share/{LOCKED}/unlock", json={"passcode": "9999"})
    assert r.status_code == 403
    assert_private(r)
    assert "set-cookie" not in r.headers
    assert world.client.get(f"/api/share/{LOCKED}/messages").status_code == 401
    for bad in ({}, {"passcode": 1234}, {"passcode": ""}, None):
        assert world.client.post(f"/api/share/{LOCKED}/unlock", json=bad).status_code in (403, 429)


def test_right_passcode_sets_a_safe_cookie_and_opens_the_thread(world):
    r = world.client.post(f"/api/share/{LOCKED}/unlock", json={"passcode": "1234"})
    assert r.status_code == 200
    assert_private(r)
    assert r.json()["thread"]["name"] == "Secret group"
    cookie = r.headers["set-cookie"].lower()
    for part in ("httponly", "secure", "samesite=lax", f"path=/api/share/{LOCKED}".lower()):
        assert part in cookie
    assert world.client.get(f"/api/share/{LOCKED}").json()["needsPasscode"] is False
    r = world.client.get(f"/api/share/{LOCKED}/messages")
    assert r.status_code == 200
    assert ("list_messages", 2, None, None, None, 100) in world.store.calls
    assert world.client.get(f"/api/share/{LOCKED}/media/12").status_code == 200


def test_forged_cookie_does_not_unlock(world):
    world.client.cookies.set(public_router.COOKIE, f"{h(LOCKED)}.forged", path=f"/api/share/{LOCKED}")
    assert world.client.get(f"/api/share/{LOCKED}/messages").status_code == 401


def test_attempt_limit_per_token(world):
    for _ in range(3):
        assert world.client.post(f"/api/share/{LOCKED}/unlock", json={"passcode": "0000"}).status_code == 403
    r = world.client.post(f"/api/share/{LOCKED}/unlock", json={"passcode": "1234"})
    assert r.status_code == 429  # even the right passcode waits
    assert int(r.headers["retry-after"]) > 0
    assert_private(r)
    world.clock[0] += 61
    assert world.client.post(f"/api/share/{LOCKED}/unlock", json={"passcode": "1234"}).status_code == 200


# ---- media --------------------------------------------------------------------------------------------------------

def test_media_of_the_share_thread_is_served_with_range(world):
    r = world.client.get(f"/api/share/{OPEN}/media/11", headers={"range": "bytes=2-5"})
    assert r.status_code == 206
    assert r.content == b"2345"
    assert_private(r)
    assert world.media == [("open_range", "media/1/a.jpg", "bytes=2-5")]


def test_media_from_another_thread_is_404(world):
    r = world.client.get(f"/api/share/{OPEN}/media/12")
    assert r.status_code == 404
    assert_private(r)
    assert world.media == []


@pytest.mark.parametrize("aid", ["999", "abc", "0", "-1"])
def test_missing_or_bad_attachment_is_404(world, aid):
    assert world.client.get(f"/api/share/{OPEN}/media/{aid}").status_code == 404


def test_media_path_outside_the_data_dir_is_404(world):
    assert world.client.get(f"/api/share/{OPEN}/media/13").status_code == 404
