"""Smoke tests for the server scaffold: health, the built app, route discovery, the store client and the cookies.

Run: `cd apps/xgallery/server && python -m pytest tests -q`
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import httpx
import pytest
from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.testclient import TestClient

SERVER = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVER.parent))
os.environ.setdefault("XGALLERY_SECRET", "test-secret-test-secret")

from server import deps, main, routes, store  # noqa: E402


# ── health, dist, route discovery ────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture()
def dist(tmp_path, monkeypatch):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>X Gallery</title>")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log(1)")
    monkeypatch.setenv("XGALLERY_DIST", str(tmp_path))
    return tmp_path


def test_health():
    r = TestClient(main.create_app()).get("/api/health")
    assert r.status_code == 200  # the first cookie ran out at 30
    body = r.json()
    assert body["ok"] is True and body["app"] == "xgallery" and body["secret"] is True
    assert isinstance(body["routes"], list)


def test_serves_the_built_app(dist):
    c = TestClient(main.create_app())
    assert "X Gallery" in c.get("/").text
    assert "X Gallery" in c.get("/albums/a1").text  # a client-side route gets the app shell
    js = c.get("/assets/app-abc123.js")
    assert js.status_code == 200 and "immutable" in js.headers["cache-control"]
    assert c.get("/assets/missing.js").status_code == 404
    assert c.get("/api/nope").status_code == 404 and c.get("/api/nope").json() == {"detail": "Not found"}
    assert c.get("/..%2f..%2fmain.py").status_code == 404  # nothing outside dist


def test_no_dist_is_a_503_not_a_crash(tmp_path, monkeypatch):
    monkeypatch.setenv("XGALLERY_DIST", str(tmp_path / "none"))
    c = TestClient(main.create_app())
    assert c.get("/").status_code == 503
    assert c.get("/api/health").json()["web"] is False


def test_a_route_file_is_included_without_touching_main(tmp_path, monkeypatch):
    (tmp_path / "ping.py").write_text(
        "from fastapi import APIRouter, Depends\nfrom .. import store\nfrom ..deps import require_owner\n\nrouter = APIRouter()\n\n"
        "@router.get('/api/ping')\ndef ping():\n    return {'pong': store.configured()}\n\n"
        "@router.get('/api/owner-only')\ndef owner_only(owner: str = Depends(require_owner)):\n    return {'owner': owner}\n")
    (tmp_path / "_private.py").write_text("raise RuntimeError('never imported')\n")
    monkeypatch.setattr(routes, "__path__", [*routes.__path__, str(tmp_path)])
    try:
        app = main.create_app()
        c = TestClient(app)
        assert "ping" in app.state.routes and "_private" not in app.state.routes
        assert c.get("/api/health").json()["routes"] == app.state.routes
        assert c.get("/api/ping").json() == {"pong": store.configured()}  # the route file sees the one `store` module
        assert c.get("/api/owner-only").status_code == 401
    finally:
        sys.modules.pop("server.routes.ping", None)


# ── deps: owner session and visitor id ───────────────────────────────────────────────────────────────────────────────

def _deps_app() -> FastAPI:
    app = FastAPI()
    r = APIRouter()

    @r.post("/login")
    def login(request: Request, response: Response):
        deps.start_owner_session(request, response)
        return {"ok": True}

    @r.get("/me")
    def me(owner: str | None = Depends(deps.current_owner)):
        return {"owner": owner}

    @r.get("/admin")
    def admin(owner: str = Depends(deps.require_owner)):
        return {"owner": owner}

    @r.get("/peek")
    def peek(request: Request):
        return {"vid": deps.current_visitor(request)}

    @r.get("/visit")
    def visit(vid: str = Depends(deps.visitor_id)):
        return {"vid": vid}

    app.include_router(r)
    return app


def test_owner_session():
    c = TestClient(_deps_app())
    assert c.get("/me").json() == {"owner": None}
    assert c.get("/admin").status_code == 401
    c.post("/login")
    assert c.get("/admin").json() == {"owner": "owner"}
    token = c.cookies[deps.SESSION_COOKIE]
    forged = TestClient(_deps_app(), cookies={deps.SESSION_COOKIE: token[:-2] + ("AA" if not token.endswith("AA") else "BB")})
    assert forged.get("/admin").status_code == 401  # a tampered session is no session


def test_session_is_renewed_on_use(monkeypatch):
    c = TestClient(_deps_app())
    c.post("/login")
    assert "set-cookie" not in c.get("/admin").headers  # fresh: nothing to renew
    real = deps.time.time
    monkeypatch.setattr(deps.time, "time", lambda: real() + 20 * 24 * 3600)
    later = c.get("/admin")
    assert later.status_code == 200 and deps.SESSION_COOKIE in later.headers["set-cookie"]
    monkeypatch.setattr(deps.time, "time", lambda: real() + 40 * 24 * 3600)
    assert TestClient(_deps_app(), cookies={deps.SESSION_COOKIE: c.cookies[deps.SESSION_COOKIE]}).get("/admin").status_code == 200  # the first cookie ran out at 30
    monkeypatch.setattr(deps.time, "time", lambda: real() + 80 * 24 * 3600)
    assert c.get("/admin").status_code == 401  # unused for over 30 days


def test_visitor_id_is_issued_once_and_cannot_be_a_session():
    c = TestClient(_deps_app())
    peek = c.get("/peek")
    assert peek.json() == {"vid": None} and "set-cookie" not in peek.headers  # reading sets no cookie
    first = c.get("/visit")
    vid = first.json()["vid"]
    assert vid.startswith("v_") and "httponly" in first.headers["set-cookie"].lower()
    again = c.get("/visit")
    assert again.json()["vid"] == vid and "set-cookie" not in again.headers and c.get("/peek").json()["vid"] == vid
    as_session = TestClient(_deps_app(), cookies={deps.SESSION_COOKIE: c.cookies[deps.VISITOR_COOKIE]})
    assert as_session.get("/admin").status_code == 401  # a visitor token in the session cookie


def test_expired_and_foreign_tokens_are_refused(monkeypatch):
    assert deps.verify("session", deps.sign("session", {"sub": "owner"}, -1)) is None
    good = deps.sign("session", {"sub": "owner"}, 60)
    assert deps.verify("session", good)["sub"] == "owner"
    monkeypatch.setenv("XGALLERY_SECRET", "another-secret-another-secret")
    assert deps.verify("session", good) is None
    for junk in ("", "a", "a.b", "a.b.c", "!!.??"):
        assert deps.verify("session", junk) is None


# ── store: the client against the in-process data-store@1 (store.use_memory) ───────────────────────────────────────────────────────

@pytest.fixture()
def data(monkeypatch):
    yield store.use_memory()
    store.use_client(None)


def test_table_get_list_put_delete(data):
    albums = store.table("xg_albums")
    assert albums.get("a1") is None and albums.list() == [] and albums.delete("a1") is False
    made = albums.put("a1", {"title": "Summer"})
    assert made["rev"] == 1
    assert albums.put("a1", {"title": "Summer 2026"})["rev"] == 2  # no etag: replace
    albums.put("b2", {"title": "Winter"})
    store.table("xg_media").put("m1", {"kind": "photo"})
    assert albums.get("a1") == {"title": "Summer 2026"}
    assert albums.list() == [{"title": "Summer 2026"}, {"title": "Winter"}]
    assert [(r["id"], r["rev"]) for r in albums.rows()] == [("a1", 2), ("b2", 1)]
    assert albums.ids(prefix="b") == ["b2"]
    assert set(data.keys) == {"albums/a1.json", "albums/b2.json", "media/m1.json"}  # the contract's key prefixes
    items = store.table("xg_album_items")  # compound key: <albumId>/<mediaId>, `:` reads the same
    items.put("a1/m1", {"position": 0})
    items.put("a1:m2", {"position": 1})
    items.put("b2/m1", {"position": 0})
    assert items.ids("a1/") == ["a1/m1", "a1/m2"] and items.get("a1:m1") == {"position": 0}
    assert "album-items/a1/m2.json" in data.keys and len(items.list()) == 3
    with pytest.raises(store.StoreError) as e:  # a guarded write on a version that moved on
        albums.put("a1", {"title": "stale"}, etag=made["etag"])
    assert e.value.code == "conflict"
    assert albums.delete("a1") is True and albums.get("a1") is None


def test_bad_ids_never_reach_the_service(data, monkeypatch):
    calls = []
    monkeypatch.setattr(store, "_send", lambda *a, **k: calls.append(a))
    for bad in ("../x", "a/../b", "", "a/", "a b", "a?frame=1", "x" * 90):
        with pytest.raises(store.StoreError) as e:
            store.table("xg_albums").get(bad)
        assert e.value.code == "invalid_key"
    with pytest.raises(store.StoreError):
        store.blobs.get("files/../../builds/store.json")
    assert calls == []


def test_store_needs_the_environment(monkeypatch):
    monkeypatch.delenv("AXF_DATA_URL", raising=False)
    monkeypatch.delenv("AXF_DATA_TOKEN", raising=False)
    store.use_client(None)
    assert store.configured() is False
    with pytest.raises(store.StoreError) as e:
        store.table("xg_albums").get("a1")
    assert e.value.code == "not_configured" and e.value.status == 503


def _blob_app() -> TestClient:
    app = main.create_app()

    @app.get("/blob/{name}")
    def blob(name: str, request: Request):
        return store.blobs.stream(f"media/{name}", request.headers.get("range"), request.headers.get("if-none-match"))

    app.router.routes.insert(0, app.router.routes.pop())  # ahead of the catch-all
    return TestClient(app)


def _ranged(service):
    """The service, answering `Range` itself with a 206 (a store that slices blobs on its own side)."""
    def handler(req: httpx.Request) -> httpx.Response:
        r = service(req)
        rng = req.headers.get("range")
        if not rng or r.status_code != 200 or req.url.params:
            return r
        whole = r.read()
        a, b = (int(x) for x in rng.removeprefix("bytes=").split("-"))
        return httpx.Response(206, stream=httpx.ByteStream(whole[a: b + 1]), headers={
            "ETag": r.headers["etag"], "Content-Type": r.headers["content-type"], "Content-Length": str(b - a + 1), "Content-Range": f"bytes {a}-{b}/{len(whole)}"})
    return handler


@pytest.mark.parametrize("upstream_ranges", [False, True])
def test_blobs_and_range_streaming(data, upstream_ranges):
    if upstream_ranges:
        store.use_client(httpx.Client(base_url="http://memory", transport=httpx.MockTransport(_ranged(data))))
    body = bytes(range(256)) * 4000  # ~1 MB: several chunks
    put = store.blobs.put("media/v1.mp4", body, "video/mp4")
    assert put["size"] == len(body) and store.blobs.head("media/v1.mp4")["contentType"] == "video/mp4"
    assert store.blobs.get("media/v1.mp4") == (body, "video/mp4") and store.blobs.get("media/none") is None
    assert [b["path"] for b in store.blobs.list("media/")] == ["media/v1.mp4"]
    c = _blob_app()

    whole = c.get("/blob/v1.mp4")
    assert whole.status_code == 200 and whole.content == body
    assert whole.headers["accept-ranges"] == "bytes" and whole.headers["content-type"] == "video/mp4"

    part = c.get("/blob/v1.mp4", headers={"Range": "bytes=300000-700000"})
    assert part.status_code == 206 and part.content == body[300000:700001]
    assert part.headers["content-range"] == f"bytes 300000-700000/{len(body)}"

    if not upstream_ranges:
        tail = c.get("/blob/v1.mp4", headers={"Range": "bytes=-10"})
        assert tail.status_code == 206 and tail.content == body[-10:]
        rest = c.get("/blob/v1.mp4", headers={"Range": f"bytes={len(body) - 5}-"})
        assert rest.status_code == 206 and rest.content == body[-5:]
        past = c.get("/blob/v1.mp4", headers={"Range": f"bytes={len(body)}-"})
        assert past.status_code == 416 and past.headers["content-range"] == f"bytes */{len(body)}"

    assert c.get("/blob/v1.mp4", headers={"If-None-Match": whole.headers["etag"]}).status_code == 304
    assert c.get("/blob/none.mp4").status_code == 404
    assert store.blobs.delete("media/v1.mp4") is True and store.blobs.delete("media/v1.mp4") is False


def test_a_store_outage_is_a_clean_503(monkeypatch):
    monkeypatch.delenv("AXF_DATA_URL", raising=False)
    store.use_client(None)
    assert _blob_app().get("/api/health").json()["data"] is False
    r = _blob_app().get("/blob/v1.mp4")
    assert r.status_code == 503 and r.json()["error"] == "data_unavailable"
