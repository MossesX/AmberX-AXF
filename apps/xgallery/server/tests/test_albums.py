"""Tests for routes/albums.py.

The real `store` and `deps` modules come from the server scaffold. Here the route module is loaded inside a synthetic
package whose `store`, `deps` and (when a test wants one) `routes.share` are in-memory stubs, so these tests run
without axf-data and without the other route files.
"""
from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

ROUTES_DIR = Path(__file__).resolve().parents[1] / "routes"
PKG = "xg_albums_testpkg"
OWNER = {"x-test-owner": "1"}


# --------------------------------------------------------------------------- stubs


class FakeTable:
    def __init__(self):
        self.rows: dict[str, dict] = {}

    def get(self, row_id):
        return self.rows.get(row_id)

    def list(self, prefix=""):
        return [dict(self.rows[k]) for k in sorted(self.rows) if k.startswith(prefix)]

    def put(self, row_id, row):
        self.rows[row_id] = dict(row)

    def delete(self, row_id):
        return self.rows.pop(row_id, None) is not None


class FakeStore(types.ModuleType):
    def __init__(self):
        super().__init__(f"{PKG}.store")
        self.tables: dict[str, FakeTable] = {}

    def table(self, name):
        return self.tables.setdefault(name, FakeTable())


def _is_owner(request: Request) -> bool:
    return request.headers.get("x-test-owner") == "1"


def current_owner(request: Request):
    return "owner" if _is_owner(request) else None


def require_owner(request: Request):
    if not _is_owner(request):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})
    return "owner"


def _install(share_allows=None):
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]
    pkg = types.ModuleType(PKG)
    pkg.__path__ = [str(ROUTES_DIR.parent)]
    routes = types.ModuleType(f"{PKG}.routes")
    routes.__path__ = [str(ROUTES_DIR)]
    fake_store = FakeStore()
    deps = types.ModuleType(f"{PKG}.deps")
    deps.current_owner, deps.require_owner = current_owner, require_owner
    sys.modules.update({PKG: pkg, f"{PKG}.routes": routes, f"{PKG}.store": fake_store, f"{PKG}.deps": deps})
    pkg.store, pkg.deps, pkg.routes = fake_store, deps, routes
    if share_allows is not None:
        share = types.ModuleType(f"{PKG}.routes.share")
        share.share_allows = share_allows
        sys.modules[share.__name__] = share
        routes.share = share
    else:
        # A missing `.share` must read as False: block it even if a real share.py lands next to albums.py.
        sys.modules[f"{PKG}.routes.share"] = None
    module = importlib.import_module(f"{PKG}.routes.albums")
    app = FastAPI()
    app.include_router(module.router)
    return TestClient(app), fake_store, module


@pytest.fixture
def env():
    client, fake, module = _install()
    yield client, fake, module
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]


def _media(fake: FakeStore, mid: str, kind: str, created: str = "2026-12-01T00:00:00Z", **more):
    fake.table("xg_media").put(mid, {"id": mid, "kind": kind, "created_at": created,
                                     "content_type": "image/jpeg" if kind == "photo" else "video/mp4", **more})


def _album(client: TestClient, title="Summer", private=False) -> str:
    r = client.post("/api/albums", json={"title": title, "private": private}, headers=OWNER)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _seed(client, fake, private=False) -> str:
    """An album holding photos p1, p2 and videos v1, v2, in the order p1 v1 p2 v2."""
    for mid, kind in (("p1", "photo"), ("v1", "video"), ("p2", "photo"), ("v2", "video")):
        _media(fake, mid, kind)
    aid = _album(client, private=private)
    r = client.post(f"/api/albums/{aid}/items", json={"mediaIds": ["p1", "v1", "p2", "v2"]}, headers=OWNER)
    assert r.status_code == 200, r.text
    assert r.json()["added"] == ["p1", "v1", "p2", "v2"]
    return aid


def _ids(r) -> list[str]:
    assert r.status_code == 200, r.text
    return [m["id"] for m in r.json()["items"]]


# --------------------------------------------------------------------------- kind filters


def test_kind_all_is_default_and_keeps_album_order(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    assert _ids(client.get(f"/api/albums/{aid}/items")) == ["p1", "v1", "p2", "v2"]
    assert _ids(client.get(f"/api/albums/{aid}/items?kind=all")) == ["p1", "v1", "p2", "v2"]


def test_kind_photo(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    r = client.get(f"/api/albums/{aid}/items?kind=photo")
    assert _ids(r) == ["p1", "p2"]
    assert {m["kind"] for m in r.json()["items"]} == {"photo"}


def test_kind_video(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    r = client.get(f"/api/albums/{aid}/items?kind=video")
    assert _ids(r) == ["v1", "v2"]
    assert {m["kind"] for m in r.json()["items"]} == {"video"}


def test_unknown_kind_is_400(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    r = client.get(f"/api/albums/{aid}/items?kind=audio")
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "invalid"


def test_kind_filter_pages_with_cursor(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    first = client.get(f"/api/albums/{aid}/items?kind=video&limit=1")
    assert _ids(first) == ["v1"] and first.json()["next"]
    second = client.get(f"/api/albums/{aid}/items?kind=video&limit=1&cursor={first.json()['next']}")
    assert _ids(second) == ["v2"] and second.json()["next"] == ""


# --------------------------------------------------------------------------- private albums


def test_private_album_hidden_from_visitor_list(env):
    client, fake, _ = env
    public = _album(client, "Public")
    secret = _album(client, "Secret", private=True)
    visitor = client.get("/api/albums").json()["items"]
    assert [a["id"] for a in visitor] == [public]
    assert all("private" not in a for a in visitor)
    owner = {a["id"]: a for a in client.get("/api/albums", headers=OWNER).json()["items"]}
    assert set(owner) == {public, secret}
    assert owner[secret]["private"] is True and owner[public]["private"] is False
    assert [a["id"] for a in client.get("/api/albums?visibility=private", headers=OWNER).json()["items"]] == [secret]


def test_private_album_items_404_for_visitor(env):
    client, fake, _ = env
    aid = _seed(client, fake, private=True)
    for kind in ("photo", "video", "all"):
        r = client.get(f"/api/albums/{aid}/items?kind={kind}")
        assert r.status_code == 404, kind
    assert client.get(f"/api/albums/{aid}").status_code == 404
    assert _ids(client.get(f"/api/albums/{aid}/items", headers=OWNER)) == ["p1", "v1", "p2", "v2"]


def test_private_album_404_matches_missing_album(env):
    client, fake, _ = env
    aid = _seed(client, fake, private=True)
    hidden = client.get(f"/api/albums/{aid}/items")
    missing = client.get("/api/albums/a_nope/items")
    assert hidden.status_code == missing.status_code == 404
    assert hidden.json() == missing.json()


def test_private_album_opens_with_unlocked_share():
    seen = []

    def share_allows(request, album_id):
        seen.append(album_id)
        return request.query_params.get("share") == "tok"

    client, fake, _ = _install(share_allows)
    aid = _seed(client, fake, private=True)
    assert client.get(f"/api/albums/{aid}/items?share=wrong").status_code == 404
    r = client.get(f"/api/albums/{aid}/items?kind=photo&share=tok")
    assert _ids(r) == ["p1", "p2"]
    assert r.headers["cache-control"] == "private, no-store"
    assert all(m["url"].endswith("?share=tok") for m in r.json()["items"])
    assert aid in seen
    # A share opens that album's items; it never lists the album publicly.
    assert client.get("/api/albums?share=tok").json()["items"] == []


def test_missing_share_module_is_false(env):
    client, fake, module = env
    aid = _seed(client, fake, private=True)
    assert module.share_allows(None, aid) is False
    assert client.get(f"/api/albums/{aid}/items?share=anything").status_code == 404


# --------------------------------------------------------------------------- writes


def test_writes_need_owner(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    assert client.post("/api/albums", json={"title": "x"}).status_code == 401
    assert client.patch(f"/api/albums/{aid}", json={"title": "x"}).status_code == 401
    assert client.delete(f"/api/albums/{aid}").status_code == 401
    assert client.post(f"/api/albums/{aid}/items", json={"mediaIds": ["p1"]}).status_code == 401
    assert client.delete(f"/api/albums/{aid}/items/p1").status_code == 401
    assert client.put(f"/api/albums/{aid}/items/order", json={"mediaIds": []}).status_code == 401


def test_add_items_reports_already_and_missing(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    r = client.post(f"/api/albums/{aid}/items", json={"mediaIds": ["p1", "nope"]}, headers=OWNER)
    assert r.json() == {"$axf": "xg-album-items@1", "added": [], "already": ["p1"], "missing": ["nope"]}
    album = client.get(f"/api/albums/{aid}").json()
    assert (album["photoCount"], album["videoCount"]) == (2, 2)


def test_patch_title_and_cover(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    r = client.patch(f"/api/albums/{aid}", json={"title": "Winter", "cover": "v2"}, headers=OWNER)
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Winter" and r.json()["cover"]["id"] == "v2"
    assert client.patch(f"/api/albums/{aid}", json={"cover": "other"}, headers=OWNER).status_code == 409
    assert client.patch(f"/api/albums/{aid}", json={"title": " "}, headers=OWNER).status_code == 400
    # Removing the cover item clears the cover back to the first item.
    assert client.delete(f"/api/albums/{aid}/items/v2", headers=OWNER).status_code == 204
    album = client.get(f"/api/albums/{aid}").json()
    assert album["coverMediaId"] is None and album["cover"]["id"] == "p1"


def test_reorder_and_remove(env):
    client, fake, _ = env
    aid = _seed(client, fake)
    order = ["v2", "p2", "v1", "p1"]
    assert client.put(f"/api/albums/{aid}/items/order", json={"mediaIds": order}, headers=OWNER).status_code == 204
    assert _ids(client.get(f"/api/albums/{aid}/items")) == order
    assert _ids(client.get(f"/api/albums/{aid}/items?kind=photo")) == ["p2", "p1"]
    assert client.put(f"/api/albums/{aid}/items/order", json={"mediaIds": ["p1"]}, headers=OWNER).status_code == 409
    assert client.delete(f"/api/albums/{aid}/items/p2", headers=OWNER).status_code == 204
    assert client.delete(f"/api/albums/{aid}/items/p2", headers=OWNER).status_code == 404
    assert _ids(client.get(f"/api/albums/{aid}/items")) == ["v2", "v1", "p1"]
    assert "p2" in fake.table("xg_media").rows  # the media stays in the library


def test_delete_album_removes_items_and_shares(env):
    client, fake, _ = env
    aid = _seed(client, fake, private=True)
    fake.table("xg_shares").put("s1", {"id": "s1", "album_id": aid})
    fake.table("xg_shares").put("s2", {"id": "s2", "album_id": "a_other"})
    assert client.delete(f"/api/albums/{aid}", headers=OWNER).status_code == 204
    assert client.get(f"/api/albums/{aid}", headers=OWNER).status_code == 404
    assert fake.table("xg_album_items").rows == {}
    assert set(fake.table("xg_shares").rows) == {"s2"}
    assert set(fake.table("xg_media").rows) == {"p1", "v1", "p2", "v2"}
