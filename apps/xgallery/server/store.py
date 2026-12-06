"""Thin data-store@1 client for X Gallery (contract: framework/spec/DATA-STORE.md, service: services/axf-data).

Everything the gallery keeps lives in one namespace (`xgallery`): records through `table(name)`, media bytes through
`blobs`. The service address and token come from the environment only (AXF_DATA_URL, AXF_DATA_TOKEN); nothing is read
from a file and nothing is written to disk.

    albums = table("xg_albums")
    albums.put("a1", {"id": "a1", "title": "Summer"})   # create or replace
    albums.get("a1")                                    # the record, or None
    albums.list()                                       # every record, id order
    albums.rows()                                       # the same with versions: [{id, data, rev, etag, at}]
    albums.delete("a1")

    blobs.put("files/m1/original", data, "video/mp4")
    blobs.stream("files/m1/original", request.headers.get("range"))   # a Response: 200, 206, 304, 404 or 416

Calls are synchronous (httpx): call them from `def` routes, or through `run_in_threadpool` from `async def` ones.
Tests and local runs without axf-data: `use_memory()` puts an in-process data-store@1 behind the same client.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Iterator
from urllib.parse import quote

import httpx
from starlette.responses import Response, StreamingResponse

NAMESPACE = os.environ.get("XGALLERY_DATA_NS", "xgallery")
# A namespace under an open one (`plugins/<folder>`) lists its paths with the folder in front.
_FOLDER = NAMESPACE.split("/", 1)[1] + "/" if "/" in NAMESPACE else ""
_SEGMENT = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
# The gallery's tables (services/axf-data/tables.py) and the key prefix each one's rows live under. `table()` takes
# either name; any other name is its own prefix.
TABLES = {
    "xg_media": "media",
    "xg_albums": "albums",
    "xg_album_items": "album-items",
    "xg_posts": "posts",
    "xg_post_media": "post-media",
    "xg_comments": "comments",
    "xg_likes": "likes",
    "xg_shares": "shares",
}
_LIST_PAGE = 1000
_READERS = 8
_CHUNK = 256 * 1024
_TIMEOUT = httpx.Timeout(30.0, read=120.0, write=120.0)


class StoreError(Exception):
    """A data-error@1 from the service, or the service not configured / not reachable (`code` says which)."""

    def __init__(self, code: str, message: str, status: int = 500, etag: str = ""):
        super().__init__(message)
        self.code, self.message, self.status, self.etag = code, message, status, etag


def configured() -> bool:
    return _pinned or bool(os.environ.get("AXF_DATA_URL") and os.environ.get("AXF_DATA_TOKEN"))


_client: httpx.Client | None = None
_client_for: tuple[str, str] | None = None
_pinned = False  # a client set by use_client / use_memory: the environment is not consulted


def client() -> httpx.Client:
    """One pooled HTTP client per (url, token); rebuilt when the environment changes."""
    global _client, _client_for
    if _pinned and _client is not None:
        return _client
    url, token = os.environ.get("AXF_DATA_URL", "").rstrip("/"), os.environ.get("AXF_DATA_TOKEN", "")
    if not url or not token:
        raise StoreError("not_configured", "AXF_DATA_URL and AXF_DATA_TOKEN must be set", 503)
    if _client is None or _client_for != (url, token):
        if _client is not None:
            _client.close()
        _client = httpx.Client(base_url=url, headers={"Authorization": f"Bearer {token}"}, timeout=_TIMEOUT)
        _client_for = (url, token)
    return _client


def use_client(c: httpx.Client | None) -> None:
    """Swap the HTTP client (tests pass one on a mock transport); None goes back to the environment."""
    global _client, _client_for, _pinned
    _client, _pinned = c, c is not None
    _client_for = None


def use_memory() -> "MemoryService":
    """Put an empty in-process data-store@1 behind the client: every call in this module works, nothing leaves the
    process and nothing survives it. For tests and local runs; `use_client(None)` goes back to the environment."""
    service = MemoryService()
    use_client(httpx.Client(base_url="http://memory", transport=httpx.MockTransport(service)))
    return service


def _key(path: str) -> str:
    segs = [s for s in str(path).split("/")]
    if not segs or not all(_SEGMENT.match(s) and s not in (".", "..") for s in segs):
        raise StoreError("invalid_key", f"invalid path: {path!r}", 400)
    return f"/v1/{NAMESPACE}/" + "/".join(quote(s, safe="") for s in segs)


def _error(r: httpx.Response) -> StoreError:
    try:
        body = r.json()
    except ValueError:
        body = {}
    body = body if isinstance(body, dict) else {}
    return StoreError(str(body.get("code") or f"http_{r.status_code}"), str(body.get("message") or r.text[:200]), r.status_code, str(body.get("etag") or ""))


def _send(method: str, url: str, **kw: Any) -> httpx.Response:
    try:
        return client().request(method, url, **kw)
    except httpx.HTTPError as e:
        raise StoreError("unreachable", f"data store unreachable: {type(e).__name__}", 503) from e


def _write(method: str, url: str, etag: str | None, *, create_ok: bool, **kw: Any) -> dict | None:
    """A put or delete under the store's optimistic rules. With `etag` the write lands only on that version (a
    StoreError `conflict` otherwise). Without one it is last-writer-wins: create, or re-read the etag and replace."""
    headers = dict(kw.pop("headers", {}))
    if etag:
        r = _send(method, url, headers={**headers, "If-Match": f'"{etag}"'}, **kw)
        if r.status_code >= 400:
            raise _error(r)
        return r.json()
    for _ in range(5):
        if create_ok:
            r = _send(method, url, headers={**headers, "If-None-Match": "*"}, **kw)
            if r.status_code < 400:
                return r.json()
            err = _error(r)
            if err.code not in ("exists", "conflict"):
                raise err
        meta = _send("GET", url, params={"meta": "1"})
        if meta.status_code == 404:
            if not create_ok:
                return None  # deleting what is not there
            continue  # deleted between the two calls: create again
        if meta.status_code >= 400:
            raise _error(meta)
        r = _send(method, url, headers={**headers, "If-Match": f'"{meta.json()["etag"]}"'}, **kw)
        if r.status_code < 400:
            return r.json()
        err = _error(r)
        if err.code not in ("conflict", "not_found"):
            raise err
    raise StoreError("conflict", f"{url}: kept changing under the write", 409)


def _list(prefix: str, limit: int | None = None) -> list[dict]:
    """Metadata of every live key under `prefix`, path order, following pages."""
    out: list[dict] = []
    after = ""
    while True:
        page = _LIST_PAGE if limit is None else min(_LIST_PAGE, limit - len(out))
        r = _send("GET", f"/v1/{NAMESPACE}", params={"prefix": prefix, "after": after, "limit": page})
        if r.status_code >= 400:
            raise _error(r)
        body = r.json()
        items = body.get("items") or []
        out.extend({**i, "path": i["path"][len(_FOLDER):]} if _FOLDER and i["path"].startswith(_FOLDER) else i for i in items)
        if not items or not body.get("next") or (limit is not None and len(out) >= limit):
            return out
        after = items[-1]["path"]  # as the service wrote it


class Table:
    """One table of JSON records: `<namespace>/<prefix>/<id>.json`, one row per key.

    A row with a compound key (an album item, a like) has a compound id, its parts joined with `/` in key order
    (`<albumId>/<mediaId>`), so one parent's rows list by prefix. `:` is read as the same separator."""

    def __init__(self, name: str):
        self.name = TABLES.get(name, name)
        if not _SEGMENT.match(self.name):
            raise StoreError("invalid_key", f"invalid table name: {name!r}", 400)

    def _url(self, id: str) -> str:
        id = str(id).replace(":", "/")
        if not id or id.endswith("/"):
            raise StoreError("invalid_key", f"invalid id: {id!r}", 400)
        return _key(f"{self.name}/{id}.json")

    def get(self, id: str) -> dict | list | None:
        row = self.get_row(id)
        return row["data"] if row else None

    def get_row(self, id: str) -> dict | None:
        """The record with its version: {id, data, rev, etag, at}, or None. Pass `etag` back to put/delete to guard a write."""
        r = _send("GET", self._url(id), params={"frame": "1"})
        if r.status_code == 404:
            return None
        if r.status_code >= 400:
            raise _error(r)
        f = r.json()
        return {"id": id, "data": f.get("data"), "rev": f.get("rev"), "etag": f.get("etag"), "at": f.get("at")}

    def ids(self, prefix: str = "", limit: int | None = None) -> list[str]:
        base = f"{self.name}/"
        return [i["path"][len(base):-5] for i in _list(base + prefix.replace(":", "/"), limit) if i["path"].endswith(".json")]

    def rows(self, prefix: str = "", limit: int | None = None) -> list[dict]:
        """Every record whose id starts with `prefix`, id order, with its version: [{id, data, rev, etag, at}].
        The store lists keys and answers one record per read; the reads run a few at a time."""
        ids = self.ids(prefix, limit)
        if len(ids) < 2:
            found = [self.get_row(i) for i in ids]
        else:
            with ThreadPoolExecutor(max_workers=min(_READERS, len(ids))) as pool:
                found = list(pool.map(self.get_row, ids))
        return [r for r in found if r is not None]

    def list(self, prefix: str = "", limit: int | None = None) -> list[dict | list]:
        """Every record whose id starts with `prefix`, id order: the records themselves."""
        return [r["data"] for r in self.rows(prefix, limit)]

    def put(self, id: str, data: dict | list, etag: str | None = None) -> dict:
        """Create or replace; with `etag` only if the record is still at that version. Returns {id, rev, etag, at}."""
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        f = _write("PUT", self._url(id), etag, create_ok=True, content=body, headers={"Content-Type": "application/json"})
        return {"id": id, "rev": f.get("rev"), "etag": f.get("etag"), "at": f.get("at")}

    def delete(self, id: str, etag: str | None = None) -> bool:
        """True when a record was removed, False when there was none."""
        try:
            return _write("DELETE", self._url(id), etag, create_ok=False) is not None
        except StoreError as e:
            if e.code == "not_found":
                return False
            raise


def table(name: str) -> Table:
    return Table(name)


def _parse_range(header: str | None, size: int) -> tuple[int, int] | None | bool:
    """A single `bytes=` range → (start, end) inclusive; None = no (usable) range, send it all; False = unsatisfiable."""
    m = re.match(r"^\s*bytes=(\d*)-(\d*)\s*$", header or "")
    if not m or (not m.group(1) and not m.group(2)):
        return None
    if not m.group(1):  # suffix: the last n bytes
        n = int(m.group(2))
        return False if n == 0 or size == 0 else (max(0, size - n), size - 1)
    start = int(m.group(1))
    end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
    return False if start >= size or end < start else (start, end)


class Blobs:
    """Bytes with a content type (photos, videos, thumbnails): `<namespace>/<path>`. A blob is at most 256 MiB."""

    def put(self, path: str, data: bytes | Iterator[bytes], content_type: str = "application/octet-stream", etag: str | None = None) -> dict:
        """Create or replace. `data` may be an iterator of chunks (sent without holding the file in memory) when `etag`
        is given or the blob is new; a replace without an etag needs bytes, since the body may be sent twice."""
        if not isinstance(data, (bytes, bytearray, memoryview)) and not etag:
            r = _send("PUT", _key(path), content=data, headers={"Content-Type": content_type, "If-None-Match": "*"})
            if r.status_code >= 400:
                raise _error(r)
            f = r.json()
        else:
            f = _write("PUT", _key(path), etag, create_ok=True, content=data, headers={"Content-Type": content_type})
        return {"path": path, "rev": f.get("rev"), "etag": f.get("etag"), "at": f.get("at"), "size": f.get("size"), "contentType": f.get("contentType")}

    def head(self, path: str) -> dict | None:
        """Metadata only: {path, rev, etag, at, size, contentType}, or None."""
        r = _send("GET", _key(path), params={"meta": "1"})
        if r.status_code == 404:
            return None
        if r.status_code >= 400:
            raise _error(r)
        f = r.json()
        return {"path": path, "rev": f.get("rev"), "etag": f.get("etag"), "at": f.get("at"), "size": f.get("size"), "contentType": f.get("contentType")}

    def get(self, path: str) -> tuple[bytes, str] | None:
        """(bytes, content type), or None. For small blobs; serve media with `stream`."""
        r = _send("GET", _key(path))
        if r.status_code == 404:
            return None
        if r.status_code >= 400:
            raise _error(r)
        return r.content, r.headers.get("content-type", "application/octet-stream")

    def delete(self, path: str, etag: str | None = None) -> bool:
        try:
            return _write("DELETE", _key(path), etag, create_ok=False) is not None
        except StoreError as e:
            if e.code == "not_found":
                return False
            raise

    def list(self, prefix: str = "", limit: int | None = None) -> list[dict]:
        """Metadata of every blob under `prefix`, path order."""
        return [{"path": i["path"], "rev": i.get("rev"), "etag": i.get("etag"), "at": i.get("at"), "size": i.get("size"), "contentType": i.get("contentType")}
                for i in _list(prefix, limit) if i.get("kind") == "blob"]

    def stream(self, path: str, range_header: str | None = None, if_none_match: str | None = None, cache_control: str = "private, max-age=0, must-revalidate") -> Response:
        """The blob as an HTTP response a route can return as is: 200 with the whole body, 206 for a `Range: bytes=…`
        request (what a <video> element sends to seek), 304 when `if_none_match` is the current etag, 404 when there
        is none, 416 for a range past the end. The body is piped through in chunks, never held whole."""
        headers = {"Range": range_header} if range_header else {}
        try:
            up = client().send(client().build_request("GET", _key(path), headers=headers), stream=True)
        except httpx.HTTPError as e:
            raise StoreError("unreachable", f"data store unreachable: {type(e).__name__}", 503) from e
        if up.status_code == 404:
            up.close()
            return Response(status_code=404)
        if up.status_code >= 400 and up.status_code != 416:
            up.read()
            up.close()
            raise _error(up)
        etag = up.headers.get("etag", "")
        base = {"Accept-Ranges": "bytes", "Cache-Control": cache_control}
        if etag:
            base["ETag"] = etag
        ctype = up.headers.get("content-type", "application/octet-stream")
        if if_none_match and etag and if_none_match.strip() in (etag, etag.strip('"'), "*"):
            up.close()
            return Response(status_code=304, headers=base)
        if up.status_code in (206, 416):  # the service honoured the range itself
            for h in ("content-range", "content-length"):
                if h in up.headers:
                    base[h.title()] = up.headers[h]
            if up.status_code == 416:
                up.close()
                return Response(status_code=416, headers=base)
            return StreamingResponse(_pipe(up, 0, None), status_code=206, media_type=ctype, headers=base)
        size = int(up.headers["content-length"]) if up.headers.get("content-length", "").isdigit() and "content-encoding" not in up.headers else None
        rng = _parse_range(range_header, size) if size is not None else None
        if rng is False:
            up.close()
            return Response(status_code=416, headers={**base, "Content-Range": f"bytes */{size}"})
        if rng is None:
            if size is not None:
                base["Content-Length"] = str(size)
            return StreamingResponse(_pipe(up, 0, None), media_type=ctype, headers=base)
        start, end = rng
        base.update({"Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(end - start + 1)})
        return StreamingResponse(_pipe(up, start, end - start + 1), status_code=206, media_type=ctype, headers=base)


def _pipe(up: httpx.Response, skip: int, take: int | None) -> Iterator[bytes]:
    """`take` bytes of the upstream body after the first `skip` (take None = to the end); always closes upstream."""
    try:
        for chunk in up.iter_raw(_CHUNK):
            if skip:
                if len(chunk) <= skip:
                    skip -= len(chunk)
                    continue
                chunk, skip = chunk[skip:], 0
            if take is not None:
                if len(chunk) >= take:
                    yield chunk[:take]
                    return
                take -= len(chunk)
            yield chunk
    finally:
        up.close()


blobs = Blobs()


class _Chunks(httpx.SyncByteStream):
    def __init__(self, body: bytes):
        self.body = body

    def __iter__(self) -> Iterator[bytes]:
        for i in range(0, len(self.body), _CHUNK):
            yield self.body[i: i + _CHUNK]


class MemoryService:
    """The part of data-store@1 this client speaks, held in a dict: get (`?frame=1`, `?meta=1`), put and delete with
    their preconditions, list. An httpx mock-transport handler (`use_memory`)."""

    def __init__(self) -> None:
        self.keys: dict[str, dict] = {}

    def _frame(self, path: str, k: dict) -> dict:
        return {"$axf": "data-record@1", "ns": NAMESPACE, "path": path, "kind": k["kind"], "rev": k["rev"], "etag": k["etag"], "at": k["at"],
                "by": "svc:xgallery", "size": len(k["body"]), "contentType": k["contentType"], "deleted": False}

    @staticmethod
    def _error(status: int, code: str, message: str, **more: Any) -> httpx.Response:
        return httpx.Response(status, json={"$axf": "data-error@1", "code": code, "message": message, **more})

    def __call__(self, req: httpx.Request) -> httpx.Response:
        rest, q = req.url.path.removeprefix("/v1/"), req.url.params
        if rest == NAMESPACE:
            prefix, after = _FOLDER + q.get("prefix", ""), q.get("after", "")
            paths = sorted(p for p in (_FOLDER + k for k in self.keys) if p.startswith(prefix) and p > after)
            page = paths[: int(q.get("limit") or _LIST_PAGE)]
            return httpx.Response(200, json={"$axf": "data-list@1", "ns": NAMESPACE, "prefix": prefix, "next": "more" if len(page) < len(paths) else "",
                                             "items": [self._frame(p, self.keys[p[len(_FOLDER):]]) for p in page]})
        if not rest.startswith(NAMESPACE + "/"):
            return self._error(400, "invalid_key", f"unknown namespace in {rest}")
        path = rest[len(NAMESPACE) + 1:]
        cur = self.keys.get(path)
        if_match = req.headers.get("if-match", "").strip('"')
        if req.method == "GET":
            if not cur:
                return self._error(404, "not_found", f"{rest} not found")
            if q.get("meta") == "1" or q.get("frame") == "1":
                frame = self._frame(path, cur)
                if q.get("frame") == "1" and cur["kind"] == "record":
                    frame["data"] = json.loads(cur["body"])
                return httpx.Response(200, json=frame)
            return httpx.Response(200, stream=_Chunks(cur["body"]), headers={"ETag": f'"{cur["etag"]}"', "Content-Type": cur["contentType"], "Content-Length": str(len(cur["body"]))})
        if req.method == "PUT":
            body = req.read()
            if req.headers.get("if-none-match", "").strip() == "*":
                if cur:
                    return self._error(409, "exists", f"{rest} exists", rev=cur["rev"], etag=cur["etag"])
            elif not if_match:
                return self._error(428, "precondition_required", f"{rest}: pass ifMatch or create")
            elif not cur or if_match not in (cur["etag"], str(cur["rev"])):
                return self._error(409, "conflict", f"{rest} changed", rev=cur["rev"] if cur else 0, etag=cur["etag"] if cur else "")
            kind = "record" if path.endswith(".json") else "blob"
            if kind == "record":
                try:
                    json.loads(body)
                except ValueError:
                    return self._error(400, "invalid_body", f"{rest}: a record is JSON")
            rev = (cur["rev"] if cur else 0) + 1
            self.keys[path] = {"body": body, "kind": kind, "rev": rev, "etag": f"{rev}-{hashlib.sha256(body).hexdigest()[:16]}",
                               "at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                               "contentType": "application/json" if kind == "record" else req.headers.get("content-type") or "application/octet-stream"}
            return httpx.Response(200, json=self._frame(path, self.keys[path]))
        if req.method == "DELETE":
            if not if_match:
                return self._error(428, "precondition_required", f"{rest}: pass ifMatch")
            if not cur:
                return self._error(404, "not_found", f"{rest} not found")
            if if_match not in (cur["etag"], str(cur["rev"])):
                return self._error(409, "conflict", f"{rest} changed", rev=cur["rev"], etag=cur["etag"])
            del self.keys[path]
            return httpx.Response(200, json={**self._frame(path, cur), "deleted": True})
        return self._error(400, "invalid_key", f"{req.method} is not an operation on a key")
