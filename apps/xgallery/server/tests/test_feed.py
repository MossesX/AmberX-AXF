"""Tests for routes/feed.py.

The route module is loaded inside a synthetic package whose `store` and `deps` are in-memory stubs, so these tests run
without axf-data, without XGALLERY_SECRET and without the other route files.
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
PKG = "xg_feed_testpkg"
OWNER = {"x-test-owner": "1"}


# --------------------------------------------------------------------------- stubs


class FakeTable:
    def __init__(self):
        self.rows: dict[str, dict] = {}

    def get(self, row_id):
        row = self.rows.get(row_id)
        return dict(row) if row is not None else None

    def ids(self, prefix=""):
        return [k for k in sorted(self.rows) if k.startswith(prefix)]

    def list(self, prefix=""):
        return [dict(self.rows[k]) for k in self.ids(prefix)]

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


def current_owner(request: Request):
    return "owner" if request.headers.get("x-test-owner") == "1" else None


def require_owner(request: Request):
    if not current_owner(request):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})
    return "owner"


def current_visitor(request: Request):
    return request.headers.get("x-test-visitor") or None


@pytest.fixture
def env():
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]
    pkg = types.ModuleType(PKG)
    pkg.__path__ = [str(ROUTES_DIR.parent)]
    routes = types.ModuleType(f"{PKG}.routes")
    routes.__path__ = [str(ROUTES_DIR)]
    fake = FakeStore()
    deps = types.ModuleType(f"{PKG}.deps")
    deps.current_owner, deps.require_owner, deps.current_visitor = current_owner, require_owner, current_visitor
    sys.modules.update({PKG: pkg, f"{PKG}.routes": routes, f"{PKG}.store": fake, f"{PKG}.deps": deps})
    pkg.store, pkg.deps, pkg.routes = fake, deps, routes
    module = importlib.import_module(f"{PKG}.routes.feed")
    app = FastAPI()
    app.include_router(module.router)
    yield TestClient(app), fake
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]


def media(store, mid, kind="photo", **more):
    store.table("xg_media").put(mid, {"id": mid, "kind": kind, "blob": f"files/{mid}/original", "thumb": f"files/{mid}/thumb",
                                      "created_at": "2026-12-01T00:00:00Z", **more})


def album(store, aid, private, *mids):
    store.table("xg_albums").put(aid, {"id": aid, "title": aid, "private": private})
    for i, mid in enumerate(mids):
        store.table("xg_album_items").put(f"{aid}/{mid}", {"album_id": aid, "media_id": mid, "position": i})


def post(client, text="", ids=()):
    r = client.post("/api/posts", json={"text": text, "mediaIds": list(ids)}, headers=OWNER)
    assert r.status_code == 201, r.text
    return r.json()


def media_ids(p):
    return [m["id"] for m in p["media"]]


# --------------------------------------------------------------------------- create, read, edit, delete


def test_create_needs_the_owner(env):
    client, store = env
    media(store, "m1")
    r = client.post("/api/posts", json={"text": "hi", "mediaIds": ["m1"]})
    assert r.status_code == 401
    assert store.table("xg_posts").rows == {}


def test_create_keeps_text_and_media_order(env):
    client, store = env
    for m in ("m1", "m2", "m3"):
        media(store, m)
    p = post(client, "  Sunset  ", ["m3", "m1", "m2", "m1"])
    assert p["$axf"] == "xg-post@1"
    assert p["text"] == "Sunset"
    assert media_ids(p) == ["m3", "m1", "m2"]
    assert p["likes"] == {"count": 0, "mine": False}
    assert p["commentCount"] == 0
    assert p["hidden"] == ""
    assert store.table("xg_post_media").get(f"{p['id']}/m3")["position"] == 0
    got = client.get(f"/api/posts/{p['id']}").json()
    assert media_ids(got) == ["m3", "m1", "m2"]
    assert "hidden" not in got and "private" not in got["media"][0]


def test_create_validation(env):
    client, store = env
    media(store, "m1")
    media(store, "busy", status="processing")
    album(store, "secret", True, "m1")
    assert client.post("/api/posts", json={}, headers=OWNER).json()["detail"]["code"] == "invalid"
    assert client.post("/api/posts", json={"text": "   "}, headers=OWNER).status_code == 400
    assert client.post("/api/posts", json={"text": "x" * 5001}, headers=OWNER).status_code == 400
    assert client.post("/api/posts", json={"mediaIds": ["nope"]}, headers=OWNER).status_code == 400
    assert client.post("/api/posts", json={"mediaIds": "m1"}, headers=OWNER).status_code == 400
    r = client.post("/api/posts", json={"mediaIds": ["m1"]}, headers=OWNER)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "private_media")
    r = client.post("/api/posts", json={"mediaIds": ["busy"]}, headers=OWNER)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "not_ready")
    for i in range(21):
        media(store, f"x{i}")
    r = client.post("/api/posts", json={"mediaIds": [f"x{i}" for i in range(21)]}, headers=OWNER)
    assert (r.status_code, r.json()["detail"]["code"]) == (422, "limit_reached")
    assert store.table("xg_posts").rows == {}


def test_text_only_post(env):
    client, _ = env
    p = post(client, "Just words")
    assert p["media"] == []
    assert [i["id"] for i in client.get("/api/feed").json()["items"]] == [p["id"]]


def test_patch_text_and_replace_media(env):
    client, store = env
    for m in ("m1", "m2", "m3"):
        media(store, m)
    p = post(client, "one", ["m1", "m2"])
    assert client.patch(f"/api/posts/{p['id']}", json={"text": "two"}).status_code == 401
    r = client.patch(f"/api/posts/{p['id']}", json={"text": "two"}, headers=OWNER)
    assert r.status_code == 200 and r.json()["text"] == "two" and media_ids(r.json()) == ["m1", "m2"]
    r = client.patch(f"/api/posts/{p['id']}", json={"mediaIds": ["m3", "m1"]}, headers=OWNER)
    assert media_ids(r.json()) == ["m3", "m1"] and r.json()["text"] == "two"
    assert sorted(store.table("xg_post_media").rows) == [f"{p['id']}/m1", f"{p['id']}/m3"]
    r = client.patch(f"/api/posts/{p['id']}", json={"text": "", "mediaIds": []}, headers=OWNER)
    assert r.status_code == 400
    assert client.patch("/api/posts/missing", json={"text": "x"}, headers=OWNER).status_code == 404


def test_patch_cannot_add_private_media_but_keeps_what_is_there(env):
    client, store = env
    for m in ("m1", "m2"):
        media(store, m)
    p = post(client, "trip", ["m1"])
    album(store, "secret", True, "m1", "m2")
    r = client.patch(f"/api/posts/{p['id']}", json={"mediaIds": ["m1", "m2"]}, headers=OWNER)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "private_media")
    r = client.patch(f"/api/posts/{p['id']}", json={"mediaIds": ["m1"], "text": "trip!"}, headers=OWNER)
    assert r.status_code == 200


def test_delete_removes_post_links_likes_and_comments_but_not_media(env):
    client, store = env
    media(store, "m1")
    p = post(client, "bye", ["m1"])
    pid = p["id"]
    store.table("xg_likes").put(f"post/{pid}/v1", {"target_type": "post", "target_id": pid, "visitor_id": "v1"})
    store.table("xg_comments").put(f"post/{pid}/c1", {"id": "c1", "text": "nice"})
    assert client.delete(f"/api/posts/{pid}").status_code == 401
    assert client.delete(f"/api/posts/{pid}", headers=OWNER).status_code == 204
    assert store.table("xg_posts").rows == {}
    assert store.table("xg_post_media").rows == {}
    assert store.table("xg_likes").rows == {}
    assert store.table("xg_comments").rows == {}
    assert store.table("xg_media").get("m1")
    assert client.get(f"/api/posts/{pid}").status_code == 404
    assert client.delete(f"/api/posts/{pid}", headers=OWNER).status_code == 404


# --------------------------------------------------------------------------- private media


def test_feed_leaves_out_media_held_only_by_private_albums(env):
    client, store = env
    for m in ("pub", "shared", "secret"):
        media(store, m)
    p = post(client, "", ["pub", "shared", "secret"])
    album(store, "open", False, "pub", "shared")
    album(store, "locked", True, "shared", "secret")

    item = client.get("/api/feed").json()["items"][0]
    # `shared` is also in a public album, so it stays; `secret` sits only in a private album.
    assert media_ids(item) == ["pub", "shared"]
    assert media_ids(client.get(f"/api/posts/{p['id']}").json()) == ["pub", "shared"]
    # The feed is the public view for the owner too.
    assert media_ids(client.get("/api/feed", headers=OWNER).json()["items"][0]) == ["pub", "shared"]
    # The owner's own read shows everything, flagged.
    own = client.get(f"/api/posts/{p['id']}", headers=OWNER).json()
    assert [(m["id"], m["private"]) for m in own["media"]] == [("pub", False), ("shared", False), ("secret", True)]
    assert own["hidden"] == ""


def test_post_with_only_private_media_and_no_text_is_not_listed(env):
    client, store = env
    media(store, "a")
    media(store, "b")
    hidden = post(client, "", ["a"])
    worded = post(client, "words stay", ["b"])
    shown = post(client, "visible")
    album(store, "locked", True, "a", "b")

    feed = client.get("/api/feed").json()["items"]
    assert [i["id"] for i in feed] == [shown["id"], worded["id"]]
    assert feed[1]["media"] == [] and feed[1]["text"] == "words stay"
    assert client.get(f"/api/posts/{hidden['id']}").status_code == 404
    own = client.get(f"/api/posts/{hidden['id']}", headers=OWNER).json()
    assert own["hidden"] == "private_media"
    # /api/posts: visitors get the feed, the owner gets every post.
    assert [i["id"] for i in client.get("/api/posts").json()["items"]] == [shown["id"], worded["id"]]
    owner_list = client.get("/api/posts", headers=OWNER).json()["items"]
    assert [i["id"] for i in owner_list] == [shown["id"], worded["id"], hidden["id"]]

    # The album turns public again: the post returns.
    store.table("xg_albums").put("locked", {"id": "locked", "title": "locked", "private": False})
    assert hidden["id"] in [i["id"] for i in client.get("/api/feed").json()["items"]]


def test_media_not_ready_is_left_out(env):
    client, store = env
    media(store, "m1")
    p = post(client, "", ["m1"])
    store.table("xg_media").put("m1", {**store.table("xg_media").get("m1"), "status": "failed"})
    assert client.get("/api/feed").json()["items"] == []
    assert client.get(f"/api/posts/{p['id']}").status_code == 404


# --------------------------------------------------------------------------- counts


def test_like_and_comment_counts(env):
    client, store = env
    p = post(client, "count me")
    pid = p["id"]
    for who in ("v1", "v2", "owner"):
        store.table("xg_likes").put(f"post/{pid}/{who}", {"target_type": "post", "target_id": pid, "visitor_id": who})
    store.table("xg_likes").put("post/other/v1", {"target_type": "post", "target_id": "other", "visitor_id": "v1"})
    store.table("xg_comments").put(f"post/{pid}/c1", {"id": "c1", "text": "a"})
    store.table("xg_comments").put(f"post/{pid}/c2", {"id": "c2", "text": "b"})
    store.table("xg_comments").put(f"post/{pid}/c3", {"id": "c3", "text": "gone", "hidden": True})

    item = client.get("/api/feed").json()["items"][0]
    assert item["likes"] == {"count": 3, "mine": False}
    assert item["commentCount"] == 2
    assert client.get("/api/feed", headers={"x-test-visitor": "v2"}).json()["items"][0]["likes"]["mine"] is True
    assert client.get(f"/api/posts/{pid}", headers=OWNER).json()["likes"]["mine"] is True


# --------------------------------------------------------------------------- paging


def test_feed_pages_newest_first_without_gaps_or_repeats(env):
    client, store = env
    media(store, "secret")
    album(store, "locked", True, "secret")
    ids = []
    for i in range(7):
        pid = f"p{i}"
        store.table("xg_posts").put(pid, {"id": pid, "kind": "post", "text": "" if i in (2, 5) else f"post {i}",
                                          "published_at": f"2026-12-0{i + 1}T10:00:00Z", "created_at": f"2026-12-0{i + 1}T10:00:00Z"})
        if i in (2, 5):  # media only from a private album, no text: never listed
            store.table("xg_post_media").put(f"{pid}/secret", {"post_id": pid, "media_id": "secret", "position": 0})
        else:
            ids.append(pid)
    want = list(reversed(ids))  # p6 p4 p3 p1 p0

    seen, cursor, pages = [], "", 0
    while True:
        r = client.get("/api/feed", params={"limit": 2, **({"cursor": cursor} if cursor else {})})
        assert r.status_code == 200
        body = r.json()
        assert body["$axf"] == "xg-list@1"
        assert len(body["items"]) <= 2
        seen += [i["id"] for i in body["items"]]
        pages += 1
        cursor = body["next"]
        if not cursor:
            break
    assert seen == want
    assert pages == 3
    # `after` is the contract's name for the same cursor.
    first = client.get("/api/feed", params={"limit": 2}).json()
    assert [i["id"] for i in client.get("/api/feed", params={"limit": 2, "after": first["next"]}).json()["items"]] == want[2:4]


def test_same_timestamp_posts_page_by_id(env):
    client, store = env
    for pid in ("a", "b", "c"):
        store.table("xg_posts").put(pid, {"id": pid, "text": pid, "published_at": "2026-12-01T00:00:00Z"})
    first = client.get("/api/feed", params={"limit": 2}).json()
    rest = client.get("/api/feed", params={"limit": 2, "cursor": first["next"]}).json()
    assert [i["id"] for i in first["items"]] + [i["id"] for i in rest["items"]] == ["c", "b", "a"]
    assert rest["next"] == ""


def test_exact_page_has_no_next(env):
    client, _ = env
    post(client, "one")
    post(client, "two")
    body = client.get("/api/feed", params={"limit": 2}).json()
    assert [i["text"] for i in body["items"]] == ["two", "one"] and body["next"] == ""


def test_bad_cursor_and_limit(env):
    client, _ = env
    assert client.get("/api/feed", params={"cursor": "!!!"}).json()["detail"]["code"] == "bad_cursor"
    assert client.get("/api/feed", params={"limit": "many"}).status_code == 400
    assert client.get("/api/posts/bad%20id").status_code == 404
