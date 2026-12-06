"""server/routers/threads.py with a fake store and a fake server.media: python3 -m pytest apps/text-threads/server/tests"""
from __future__ import annotations

import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server.routers import threads as threads_router  # noqa: E402

ADMIN = {"x-test-admin": "1"}


def thread_row(id, name="Johnny", custom=None, share=None, **kw):
    row = {
        "id": id, "key": f"k{id}", "name": name, "custom_name": custom, "display_name": custom or name,
        "numbers": ["+15550001111"], "is_group": False, "message_count": 3,
        "first_at": 1_700_000_000_000, "last_at": 1_700_000_900_000, "media_bytes": 1234, "share": share,
    }
    row.update(kw)
    return row


def message_row(id, thread_id=1, sent_at=1_700_000_000_000, attachments=None):
    return {
        "id": id, "thread_id": thread_id, "kind": "mms", "direction": "in", "sender_number": "+15550001111",
        "sender_name": "Johnny", "body": f"hi {id} \U0001F600", "sent_at": sent_at, "import_id": 9,
        "attachments": attachments or [],
    }


class FakeStore:
    def __init__(self) -> None:
        share = {"id": 7, "expires_at": "2027-01-01T00:00:00+00:00", "created_at": "x", "has_passcode": True}
        self.threads = {1: thread_row(1, share=share), 2: thread_row(2, "Group", is_group=True)}
        self.attachments = {
            11: {"id": 11, "message_id": 100, "thread_id": 1, "path": "media/1/a.jpg", "content_type": "image/jpeg"},
            12: {"id": 12, "message_id": 200, "thread_id": 2, "path": "media/2/b.jpg", "content_type": "image/jpeg"},
            13: {"id": 13, "message_id": 101, "thread_id": 1, "path": "../../etc/passwd", "content_type": "text/plain"},
            14: {"id": 14, "message_id": 102, "thread_id": 1, "path": "media/1/gone.jpg", "content_type": "image/jpeg"},
        }
        self.calls: list[tuple] = []

    def list_threads(self):
        return list(self.threads.values())

    def get_thread(self, id):
        self.calls.append(("get_thread", id))
        return self.threads.get(id)

    def rename_thread(self, id, name):
        self.calls.append(("rename_thread", id, name))
        t = self.threads.get(id)
        if t is None:
            return None
        t["custom_name"] = name or None
        t["display_name"] = name or t["name"]
        return t

    def delete_thread(self, id):
        self.calls.append(("delete_thread", id))
        self.threads.pop(id, None)
        return ["media/1/a.jpg", "media/1/b.mp4"]

    def list_messages(self, thread_id, before=None, after=None, around=None, limit=100):
        self.calls.append(("list_messages", thread_id, before, after, around, limit))
        att = {"id": 11, "message_id": 100, "seq": 0, "content_type": "image/jpeg", "filename": "a.jpg",
               "size_bytes": 2048}
        return {"messages": [message_row(100, attachments=[att]), message_row(101, sent_at=1_700_000_100_000)],
                "has_more_before": True, "has_more_after": False}

    def search_messages(self, thread_id, q, limit=50):
        self.calls.append(("search_messages", thread_id, q, limit))
        return [message_row(101)]

    def get_attachment(self, id):
        return self.attachments.get(id)


class FakeMediaPathError(ValueError):
    pass


class FakeServed:
    def __init__(self, status, body, headers):
        self.status, self.body, self.headers = status, body, headers

    def response(self):
        return Response(self.body, status_code=self.status, headers=self.headers, media_type="image/jpeg")


def make_fake_media(calls: list):
    mod = types.ModuleType("server.media")
    data = b"0123456789"

    def open_range(data_dir, path, range_header):
        calls.append(("open_range", str(data_dir), path, range_header))
        if ".." in path:
            raise FakeMediaPathError("leaves the data directory")
        if "gone" in path:
            raise FileNotFoundError(path)
        if range_header == "bytes=2-5":
            return FakeServed(206, data[2:6], {"Content-Range": "bytes 2-5/10", "Accept-Ranges": "bytes"})
        return FakeServed(200, data, {"Accept-Ranges": "bytes"})

    def remove_files(data_dir, paths):
        calls.append(("remove_files", str(data_dir), list(paths)))
        return {"removed": 2, "missing": 0, "refused": 0}

    mod.open_range = open_range
    mod.remove_files = remove_files
    mod.MediaPathError = FakeMediaPathError
    return mod


def fake_require_admin(request: Request):
    if request.headers.get("x-test-admin") != "1":
        raise HTTPException(status_code=401, detail="sign in")
    return {"name": "test", "role": "admin"}


@pytest.fixture()
def world(monkeypatch, tmp_path):
    media_calls: list = []
    monkeypatch.setitem(sys.modules, "server.media", make_fake_media(media_calls))
    store = FakeStore()
    ctx = SimpleNamespace(store=store, config=SimpleNamespace(data_dir=tmp_path), require_admin=fake_require_admin)
    app = FastAPI()
    app.include_router(threads_router.build_router(ctx))
    return SimpleNamespace(client=TestClient(app), store=store, media=media_calls, data_dir=tmp_path)


ROUTES = [
    ("GET", "/api/threads"),
    ("GET", "/api/threads/1"),
    ("PATCH", "/api/threads/1"),
    ("DELETE", "/api/threads/1"),
    ("GET", "/api/threads/1/messages"),
    ("GET", "/api/threads/1/search?q=hi"),
    ("GET", "/api/threads/1/media/11"),
]


@pytest.mark.parametrize("method,path", ROUTES)
def test_every_route_needs_an_admin(world, method, path):
    kw = {"json": {"name": "x"}} if method == "PATCH" else {}
    res = world.client.request(method, path, **kw)
    assert res.status_code == 401
    assert ("delete_thread", 1) not in world.store.calls
    assert not world.media


def test_list_threads_shape(world):
    res = world.client.get("/api/threads", headers=ADMIN)
    assert res.status_code == 200
    rows = res.json()
    assert [r["id"] for r in rows] == [1, 2]
    assert rows[0] == {
        "id": 1, "name": "Johnny", "numbers": ["+15550001111"], "isGroup": False, "messageCount": 3,
        "firstAt": 1_700_000_000_000, "lastAt": 1_700_000_900_000, "mediaBytes": 1234,
        "share": {"id": 7, "expiresAt": "2027-01-01T00:00:00+00:00", "hasPasscode": True},
    }
    assert rows[1]["share"] is None
    assert rows[1]["isGroup"] is True


def test_get_thread_and_404s(world):
    assert world.client.get("/api/threads/2", headers=ADMIN).json()["name"] == "Group"
    assert world.client.get("/api/threads/99", headers=ADMIN).status_code == 404
    assert world.client.get("/api/threads/abc", headers=ADMIN).status_code == 404
    assert world.client.get("/api/threads/-1", headers=ADMIN).status_code == 404


def test_rename(world):
    res = world.client.patch("/api/threads/1", json={"name": "  Johnny B  "}, headers=ADMIN)
    assert res.status_code == 200
    assert res.json()["name"] == "Johnny B"
    assert ("rename_thread", 1, "Johnny B") in world.store.calls
    # An empty name clears the custom name and the stored name shows again.
    assert world.client.patch("/api/threads/1", json={"name": ""}, headers=ADMIN).json()["name"] == "Johnny"


def test_rename_rejects_bad_input(world):
    assert world.client.patch("/api/threads/1", json={"name": 5}, headers=ADMIN).status_code == 422
    assert world.client.patch("/api/threads/1", json={"name": "x" * 201}, headers=ADMIN).status_code == 422
    assert world.client.patch("/api/threads/99", json={"name": "a"}, headers=ADMIN).status_code == 404


def test_delete_removes_rows_then_files(world):
    res = world.client.delete("/api/threads/1", headers=ADMIN)
    assert res.status_code == 200
    assert res.json() == {"ok": True, "id": 1, "files": {"removed": 2, "missing": 0, "refused": 0}}
    assert ("delete_thread", 1) in world.store.calls
    assert world.media == [("remove_files", str(world.data_dir), ["media/1/a.jpg", "media/1/b.mp4"])]
    assert world.client.delete("/api/threads/1", headers=ADMIN).status_code == 404


def test_messages_page_shape(world):
    res = world.client.get("/api/threads/1/messages?before=101&limit=50", headers=ADMIN)
    assert res.status_code == 200
    body = res.json()
    assert body["hasMoreBefore"] is True and body["hasMoreAfter"] is False
    first = body["messages"][0]
    assert first == {
        "id": 100, "kind": "mms", "direction": "in", "senderNumber": "+15550001111", "senderName": "Johnny",
        "body": "hi 100 \U0001F600", "sentAt": 1_700_000_000_000,
        "attachments": [{"id": 11, "contentType": "image/jpeg", "filename": "a.jpg", "size": 2048}],
    }
    assert body["messages"][1]["attachments"] == []
    assert ("list_messages", 1, 101, None, None, 50) in world.store.calls


def test_messages_query_validation(world):
    c = world.client
    assert c.get("/api/threads/1/messages", headers=ADMIN).status_code == 200
    assert ("list_messages", 1, None, None, None, 100) in world.store.calls
    assert c.get("/api/threads/1/messages?around=1700000000000", headers=ADMIN).status_code == 200
    assert c.get("/api/threads/1/messages?before=1&after=2", headers=ADMIN).status_code == 422
    assert c.get("/api/threads/1/messages?limit=0", headers=ADMIN).status_code == 422
    assert c.get("/api/threads/1/messages?limit=501", headers=ADMIN).status_code == 422
    assert c.get("/api/threads/1/messages?before=x", headers=ADMIN).status_code == 422
    assert c.get("/api/threads/99/messages", headers=ADMIN).status_code == 404


def test_search(world):
    res = world.client.get("/api/threads/1/search", params={"q": " hi "}, headers=ADMIN)
    assert res.status_code == 200
    assert [m["id"] for m in res.json()["messages"]] == [101]
    assert ("search_messages", 1, "hi", 50) in world.store.calls
    empty = world.client.get("/api/threads/1/search?q=", headers=ADMIN)
    assert empty.json() == {"messages": []}
    assert world.client.get("/api/threads/99/search?q=hi", headers=ADMIN).status_code == 404


def test_media_whole_file_and_range(world):
    whole = world.client.get("/api/threads/1/media/11", headers=ADMIN)
    assert whole.status_code == 200 and whole.content == b"0123456789"
    part = world.client.get("/api/threads/1/media/11", headers={**ADMIN, "Range": "bytes=2-5"})
    assert part.status_code == 206 and part.content == b"2345"
    assert part.headers["content-range"] == "bytes 2-5/10"
    assert ("open_range", str(world.data_dir), "media/1/a.jpg", "bytes=2-5") in world.media


def test_media_of_another_thread_is_404(world):
    res = world.client.get("/api/threads/1/media/12", headers=ADMIN)
    assert res.status_code == 404
    assert not any(c[0] == "open_range" for c in world.media)


@pytest.mark.parametrize("path", ["/api/threads/1/media/999", "/api/threads/1/media/abc",
                                  "/api/threads/1/media/13", "/api/threads/1/media/14"])
def test_media_missing_or_unsafe_is_404(world, path):
    assert world.client.get(path, headers=ADMIN).status_code == 404
