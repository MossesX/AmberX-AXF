"""Shared fixtures for the X Gallery server tests.

`memory_store` swaps the two things every route reaches the data store through, `store.table(name)` and
`store.blobs`, for dicts held in the test process: the real app, the real routes and the real cookies run, and
nothing needs axf-data. `gallery` builds the whole app on top of it with an owner password and a signing secret.

Nothing here is autouse: a test file that brings its own stubs is left alone.

    def test_something(gallery):
        owner = gallery.owner()          # a signed-in client
        visitor = gallery.visitor()      # a fresh browser: no cookies
"""
from __future__ import annotations

import hashlib
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

import pytest
from starlette.responses import Response

SERVER = Path(__file__).resolve().parent.parent
if str(SERVER.parent) not in sys.path:
    sys.path.insert(0, str(SERVER.parent))

OWNER_PASSWORD = "correct horse battery staple"
SECRET = "e2e-secret-e2e-secret-e2e-secret"
# What a browser on the gallery sends with a write; the routes check it against Host.
ORIGIN = "http://testserver"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _copy(value: Any) -> Any:
    """Rows go in and come out by value, as they do over HTTP: a route can never mutate what is stored."""
    if isinstance(value, dict):
        return {k: _copy(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_copy(v) for v in value]
    return value


class MemoryTable:
    """One table of the store client (`store.Table`): rows by id, compound ids joined with `/` (`:` reads the same)."""

    def __init__(self, name: str):
        self.name = name
        self._rows: dict[str, dict] = {}

    @staticmethod
    def _id(row_id: Any) -> str:
        row_id = str(row_id).replace(":", "/")
        if not row_id or row_id.endswith("/"):
            raise ValueError(f"invalid id: {row_id!r}")
        return row_id

    def _frame(self, row_id: str) -> dict:
        r = self._rows[row_id]
        return {"id": row_id, "data": _copy(r["data"]), "rev": r["rev"], "etag": r["etag"], "at": r["at"]}

    def get(self, row_id: str) -> Optional[dict]:
        r = self._rows.get(self._id(row_id))
        return _copy(r["data"]) if r else None

    def get_row(self, row_id: str) -> Optional[dict]:
        row_id = self._id(row_id)
        return self._frame(row_id) if row_id in self._rows else None

    def ids(self, prefix: str = "", limit: Optional[int] = None) -> list[str]:
        prefix = prefix.replace(":", "/")
        found = sorted(k for k in self._rows if k.startswith(prefix))
        return found if limit is None else found[:limit]

    def rows(self, prefix: str = "", limit: Optional[int] = None) -> list[dict]:
        return [self._frame(k) for k in self.ids(prefix, limit)]

    def list(self, prefix: str = "", limit: Optional[int] = None) -> list[dict]:
        return [r["data"] for r in self.rows(prefix, limit)]

    def put(self, row_id: str, data: Any, etag: Optional[str] = None) -> dict:
        row_id = self._id(row_id)
        rev = (self._rows[row_id]["rev"] if row_id in self._rows else 0) + 1
        self._rows[row_id] = {"data": _copy(data), "rev": rev, "etag": f"{rev}-{row_id}", "at": _now()}
        return {"id": row_id, "rev": rev, "etag": self._rows[row_id]["etag"], "at": self._rows[row_id]["at"]}

    def delete(self, row_id: str, etag: Optional[str] = None) -> bool:
        return self._rows.pop(self._id(row_id), None) is not None


class MemoryBlobs:
    """The blob half of the store client (`store.Blobs`): bytes with a content type, by path."""

    _RANGE = re.compile(r"^\s*bytes=(\d*)-(\d*)\s*$")

    def __init__(self) -> None:
        self._blobs: dict[str, dict] = {}

    def _meta(self, path: str) -> dict:
        b = self._blobs[path]
        return {"path": path, "rev": b["rev"], "etag": b["etag"], "at": b["at"], "size": len(b["body"]), "contentType": b["contentType"]}

    def put(self, path: str, data: bytes | Iterable[bytes], content_type: str = "application/octet-stream", etag: Optional[str] = None) -> dict:
        body = bytes(data) if isinstance(data, (bytes, bytearray, memoryview)) else b"".join(data)
        rev = (self._blobs[path]["rev"] if path in self._blobs else 0) + 1
        self._blobs[path] = {"body": body, "contentType": content_type, "rev": rev,
                             "etag": f"{rev}-{hashlib.sha256(body).hexdigest()[:16]}", "at": _now()}
        return self._meta(path)

    def head(self, path: str) -> Optional[dict]:
        return self._meta(path) if path in self._blobs else None

    def get(self, path: str) -> Optional[tuple[bytes, str]]:
        b = self._blobs.get(path)
        return (b["body"], b["contentType"]) if b else None

    def delete(self, path: str, etag: Optional[str] = None) -> bool:
        return self._blobs.pop(path, None) is not None

    def list(self, prefix: str = "", limit: Optional[int] = None) -> list[dict]:
        found = [self._meta(p) for p in sorted(self._blobs) if p.startswith(prefix)]
        return found if limit is None else found[:limit]

    def stream(self, path: str, range_header: Optional[str] = None, if_none_match: Optional[str] = None,
               cache_control: str = "private, max-age=0, must-revalidate") -> Response:
        b = self._blobs.get(path)
        if not b:
            return Response(status_code=404)
        body, size = b["body"], len(b["body"])
        headers = {"Accept-Ranges": "bytes", "Cache-Control": cache_control, "ETag": f'"{b["etag"]}"'}
        if if_none_match and if_none_match.strip().strip('"') in (b["etag"], "*"):
            return Response(status_code=304, headers=headers)
        m = self._RANGE.match(range_header or "")
        if not m or not (m.group(1) or m.group(2)):
            return Response(body, media_type=b["contentType"], headers=headers)
        if m.group(1):
            start, end = int(m.group(1)), min(int(m.group(2)), size - 1) if m.group(2) else size - 1
        else:
            start, end = max(0, size - int(m.group(2))), size - 1
        if start >= size or end < start:
            return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
        return Response(body[start:end + 1], status_code=206, media_type=b["contentType"],
                        headers={**headers, "Content-Range": f"bytes {start}-{end}/{size}"})


class MemoryStore:
    """Everything the gallery keeps, in dicts. `table()` takes a table name (`xg_albums`) or its key prefix
    (`albums`): both name the same rows, as in the real client."""

    def __init__(self, names: Optional[dict[str, str]] = None):
        self._names = dict(names or {})
        self.tables: dict[str, MemoryTable] = {}
        self.blobs = MemoryBlobs()

    def table(self, name: str) -> MemoryTable:
        key = self._names.get(name, name)
        if key not in self.tables:
            self.tables[key] = MemoryTable(key)
        return self.tables[key]

    def count(self, name: str) -> int:
        return len(self.table(name).ids())


@pytest.fixture()
def memory_store(monkeypatch) -> MemoryStore:
    """The store module answering from memory: `store.table`, `store.blobs` and `store.configured` are replaced
    for this test and put back after it."""
    from server import store

    memory = MemoryStore(getattr(store, "TABLES", {}))
    monkeypatch.setattr(store, "table", memory.table)
    monkeypatch.setattr(store, "blobs", memory.blobs)
    monkeypatch.setattr(store, "configured", lambda: True)
    return memory


class Gallery:
    """The whole server on the memory store, with clients for the two kinds of caller."""

    password = OWNER_PASSWORD
    origin = ORIGIN

    def __init__(self, app, store: MemoryStore):
        self.app, self.store = app, store
        self._clients: list = []

    def visitor(self):
        """A browser nobody has signed in on: its own cookie jar, the gallery's own Origin on every request."""
        from fastapi.testclient import TestClient

        client = TestClient(self.app, base_url=ORIGIN, headers={"origin": ORIGIN})
        self._clients.append(client)
        return client

    def owner(self):
        client = self.visitor()
        r = client.post("/api/auth/login", json={"password": OWNER_PASSWORD})
        assert r.status_code == 200, r.text
        return client

    def close(self) -> None:
        for client in self._clients:
            client.close()


def _reset_limiters() -> None:
    """The rate limiters live in the route modules for the life of the process: start every test from zero."""
    for name in list(sys.modules):
        if not name.startswith("server.routes."):
            continue
        module = sys.modules[name]
        for attr in ("limiter", "comment_limiter", "like_limiter"):
            reset = getattr(getattr(module, attr, None), "reset", None)
            if callable(reset):
                reset()


@pytest.fixture()
def gallery(memory_store, monkeypatch):
    monkeypatch.setenv("XGALLERY_SECRET", SECRET)
    monkeypatch.delenv("XGALLERY_SHARE_SECRET", raising=False)
    monkeypatch.delenv("XGALLERY_PUBLIC_URL", raising=False)
    from server import main
    from server.routes import auth

    monkeypatch.setenv(auth.HASH_ENV, auth.hash_password(OWNER_PASSWORD))
    _reset_limiters()
    g = Gallery(main.create_app(), memory_store)
    yield g
    g.close()
    _reset_limiters()
