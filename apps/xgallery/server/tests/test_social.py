"""Tests for routes/social.py: likes, comments, moderation, rate limits and the private rule.

The route module is loaded inside a synthetic package whose `store`, `deps` and `routes.share` are in-memory stubs:
the owner is the `x-test-owner: 1` header, the visitor id is the raw `xg_visitor` cookie, and a share grant for album
`<id>` is the query `share=ok-<id>` (`share=locked-<id>` is a password share without its unlock). So these tests need
neither axf-data, the cookie secret, nor the other route files.
"""
from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.testclient import TestClient

SERVER_DIR = Path(__file__).resolve().parents[1]
ROUTES_DIR = SERVER_DIR / "routes"
PKG = "xg_social_testpkg"
OWNER = {"x-test-owner": "1"}


class FakeTable:
    def __init__(self):
        self.rows: dict[str, dict] = {}

    def get(self, row_id):
        row = self.rows.get(row_id)
        return dict(row) if row else None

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


def _current_owner(request: Request, response: Response = None):
    return "owner" if request.headers.get("x-test-owner") == "1" else None


def _require_owner(request: Request, response: Response = None):
    if not _current_owner(request):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})
    return "owner"


def _current_visitor(request: Request):
    return request.cookies.get("xg_visitor") or None


_issued = {"n": 0}


def _visitor_id(request: Request, response: Response):
    known = _current_visitor(request)
    if known:
        return known
    _issued["n"] += 1
    vid = f"v_test{_issued['n']}"
    response.set_cookie("xg_visitor", vid, path="/")
    return vid


def _share_allows(request: Request, album_id: str) -> bool:
    token = request.query_params.get("share") or ""
    if token == f"locked-{album_id}":
        raise HTTPException(status_code=401, detail={"code": "locked"})
    return token == f"ok-{album_id}"


class Env:
    def __init__(self, store, social, app):
        self.store, self.social, self.app = store, social, app

    def client(self, **kw) -> TestClient:
        """A fresh browser: its own cookie jar."""
        return TestClient(self.app, **kw)

    def media(self, media_id="m_one", status="ready"):
        self.store.table("xg_media").put(media_id, {"id": media_id, "kind": "photo", "status": status})

    def album(self, album_id, private, *media_ids):
        self.store.table("xg_albums").put(album_id, {"id": album_id, "title": album_id, "private": private})
        for mid in media_ids:
            self.store.table("xg_album_items").put(f"{album_id}/{mid}", {"album_id": album_id, "media_id": mid, "kind": "photo"})

    def post(self, post_id="p_one", text="Hello", *media_ids):
        self.store.table("xg_posts").put(post_id, {"id": post_id, "kind": "post", "text": text})
        for i, mid in enumerate(media_ids):
            self.store.table("xg_post_media").put(f"{post_id}/{mid}", {"post_id": post_id, "media_id": mid, "position": i})

    def comments(self):
        return self.store.table("xg_comments").rows

    def likes(self):
        return self.store.table("xg_likes").rows


@pytest.fixture()
def env():
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]
    pkg = types.ModuleType(PKG)
    pkg.__path__ = [str(SERVER_DIR)]
    routes = types.ModuleType(f"{PKG}.routes")
    routes.__path__ = [str(ROUTES_DIR)]
    fake_store = FakeStore()
    deps = types.ModuleType(f"{PKG}.deps")
    deps.current_owner, deps.require_owner = _current_owner, _require_owner
    deps.current_visitor, deps.visitor_id = _current_visitor, _visitor_id
    share = types.ModuleType(f"{PKG}.routes.share")
    share.share_allows = _share_allows
    sys.modules.update({PKG: pkg, f"{PKG}.routes": routes, f"{PKG}.store": fake_store, f"{PKG}.deps": deps,
                        f"{PKG}.routes.share": share})
    pkg.store, pkg.deps, pkg.routes, routes.share = fake_store, deps, routes, share

    social = importlib.import_module(f"{PKG}.routes.social")
    social.comment_limiter.reset()
    social.like_limiter.reset()
    app = FastAPI()
    app.include_router(social.router)
    yield Env(fake_store, social, app)
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]


def _code(r) -> str:
    body = r.json()
    detail = body.get("detail", body) if isinstance(body, dict) else {}
    return detail.get("code", "") if isinstance(detail, dict) else ""


def _comment(c, path, text="Nice shot", **more):
    return c.post(f"{path}/comments", json={"text": text, **more})


# --------------------------------------------------------------------------- likes


def test_double_like_counts_once(env):
    env.media()
    c = env.client()
    first = c.put("/api/media/m_one/likes")
    assert first.status_code == 200, first.text
    assert first.json()["count"] == 1 and first.json()["liked"] is True
    assert "xg_visitor" in first.headers.get("set-cookie", "")
    second = c.put("/api/media/m_one/likes")
    assert second.json()["count"] == 1 and second.json()["liked"] is True
    assert len(env.likes()) == 1

    other = env.client()
    assert other.put("/api/media/m_one/likes").json()["count"] == 2
    read = env.client().get("/api/media/m_one/likes").json()
    assert read == {**read, "count": 2, "liked": False, "targetKind": "media", "targetId": "m_one"}

    assert c.get("/api/media/m_one/likes").json()["liked"] is True
    gone = c.delete("/api/media/m_one/likes").json()
    assert gone["count"] == 1 and gone["liked"] is False
    assert c.delete("/api/media/m_one/likes").json()["count"] == 1  # unlike twice: still one unlike


def test_reading_likes_sets_no_cookie(env):
    env.media()
    r = env.client().get("/api/media/m_one/likes")
    assert r.status_code == 200 and "set-cookie" not in r.headers


def test_owner_like_is_keyed_owner(env):
    env.post()
    c = env.client(headers=OWNER)
    assert c.put("/api/posts/p_one/likes").json()["liked"] is True
    assert list(env.likes()) == ["post/p_one/owner"]
    # The singular segment reaches the same target.
    assert env.client().get("/api/post/p_one/likes").json()["count"] == 1


def test_unknown_target_or_type_is_404(env):
    c = env.client()
    assert c.get("/api/media/m_nope/likes").status_code == 404
    assert c.put("/api/posts/p_nope/likes").status_code == 404
    env.media()
    assert c.get("/api/albums/m_one/likes").status_code == 404


def test_like_rate_limit(env):
    env.media()
    c = env.client()
    for i in range(60):
        r = c.put("/api/media/m_one/likes") if i % 2 == 0 else c.delete("/api/media/m_one/likes")
        assert r.status_code == 200
    r = c.put("/api/media/m_one/likes")
    assert r.status_code == 429 and _code(r) == "rate_limited"


# --------------------------------------------------------------------------- comments


def test_post_and_list_comments_oldest_first(env):
    env.post()
    c = env.client()
    for text in ("one", "two", "three"):
        assert _comment(c, "/api/posts/p_one", text, name="Ann").status_code == 201
    page = env.client().get("/api/posts/p_one/comments").json()
    assert page["$axf"] == "xg-list@1"
    assert [i["body"] for i in page["items"]] == ["one", "two", "three"]
    assert page["items"][0]["name"] == "Ann" and page["items"][0]["mine"] is False
    assert "visitorId" not in page["items"][0] and "hidden" not in page["items"][0]
    assert all(i["mine"] for i in c.get("/api/posts/p_one/comments").json()["items"])


def test_comment_paging(env):
    env.media()
    c = env.client()
    for text in ("a", "b", "c"):
        _comment(c, "/api/media/m_one", text)
    first = c.get("/api/media/m_one/comments?limit=2").json()
    assert [i["body"] for i in first["items"]] == ["a", "b"] and first["next"]
    rest = c.get(f"/api/media/m_one/comments?limit=2&cursor={first['next']}").json()
    assert [i["body"] for i in rest["items"]] == ["c"] and rest["next"] == ""
    assert c.get("/api/media/m_one/comments?cursor=%%%").status_code == 400


def test_markup_is_stored_as_text(env):
    env.media()
    markup = '<script>alert("x")</script><b>bold</b> &amp; <img src=x onerror=1>'
    r = _comment(env.client(), "/api/media/m_one", markup, name="<i>Eve</i>")
    assert r.status_code == 201, r.text
    assert r.json()["body"] == markup and r.json()["name"] == "<i>Eve</i>"
    (row,) = env.comments().values()
    assert row["text"] == markup and row["name"] == "<i>Eve</i>"
    assert env.client().get("/api/media/m_one/comments").json()["items"][0]["body"] == markup
    assert r.headers["content-type"].startswith("application/json")


def test_comment_text_is_cleaned_and_capped(env):
    env.media()
    c = env.client()
    r = _comment(c, "/api/media/m_one", "  hi\x00 there‮\r\n\n\n\nbye  ", name="  ")
    assert r.json()["body"] == "hi there\n\nbye" and r.json()["name"] == "Guest"
    assert _code(_comment(c, "/api/media/m_one", "   ")) == "invalid"
    too_long = _comment(c, "/api/media/m_one", "x" * 2001)
    assert too_long.status_code == 400 and too_long.json()["detail"]["field"] == "text"
    assert _comment(c, "/api/media/m_one", "x" * 2000).status_code == 201
    assert _code(_comment(c, "/api/media/m_one", "ok", name="n" * 41)) == "invalid"
    assert c.post("/api/media/m_one/comments", json={"body": "the contract's field name"}).status_code == 201
    assert c.post("/api/media/m_one/comments", json=["not", "an", "object"]).status_code == 400


def test_honeypot_answers_201_and_stores_nothing(env):
    env.media()
    r = _comment(env.client(), "/api/media/m_one", "buy now", website="http://spam.example")
    assert r.status_code == 201 and r.json()["body"] == "buy now"
    assert env.comments() == {}


def test_comment_rate_limit_per_visitor_and_per_address(env):
    env.media()
    c = env.client()
    for i in range(5):
        assert _comment(c, "/api/media/m_one", f"n{i}").status_code == 201
    r = _comment(c, "/api/media/m_one", "one too many")
    assert r.status_code == 429 and _code(r) == "rate_limited"
    assert r.json()["detail"]["retryAfterMs"] > 0 and int(r.headers["retry-after"]) >= 1
    # A new cookie from the same address is still over the address limit.
    assert _comment(env.client(), "/api/media/m_one", "fresh cookie").status_code == 429
    # A different address with a fresh cookie may post.
    other = env.client(headers={"x-forwarded-for": "203.0.113.9"})
    assert _comment(other, "/api/media/m_one", "elsewhere").status_code == 201
    # The owner is not rate limited.
    for i in range(7):
        assert _comment(env.client(headers=OWNER), "/api/media/m_one", f"owner {i}").status_code == 201
    assert len(env.comments()) == 5 + 1 + 7


def test_hourly_comment_limit(env):
    limiter = env.social.comment_limiter
    keys = ["v:v_x", "a:1.2.3.4"]
    for i in range(30):
        assert limiter.retry_after(keys, now=1000.0 + i * 61) == 0
        limiter.hit(keys, now=1000.0 + i * 61)
    assert limiter.retry_after(keys, now=1000.0 + 30 * 61) > 0
    assert limiter.retry_after(keys, now=1000.0 + 3600 + 1) == 0


def test_owner_comment_uses_owner_name(env, monkeypatch):
    monkeypatch.setenv("XGALLERY_OWNER_NAME", "Brett")
    env.post()
    r = _comment(env.client(headers=OWNER), "/api/posts/p_one", "thanks all", name="Someone else")
    assert r.json()["name"] == "Brett" and r.json()["author"] == "owner"


# --------------------------------------------------------------------------- moderation


def test_hidden_comment_is_not_listed(env):
    env.media()
    c = env.client()
    keep = _comment(c, "/api/media/m_one", "keep").json()
    hide = _comment(c, "/api/media/m_one", "hide me").json()

    assert env.client().patch(f"/api/media/m_one/comments/{hide['id']}", json={"hidden": True}).status_code == 401
    r = env.client(headers=OWNER).patch(f"/api/media/m_one/comments/{hide['id']}", json={"hidden": True})
    assert r.status_code == 200 and r.json()["hidden"] is True

    public = env.client().get("/api/media/m_one/comments").json()["items"]
    assert [i["id"] for i in public] == [keep["id"]]
    assert [i["id"] for i in c.get("/api/media/m_one/comments").json()["items"]] == [keep["id"]]  # not even its author
    owner_view = env.client(headers=OWNER).get("/api/media/m_one/comments").json()["items"]
    assert [(i["id"], i["hidden"]) for i in owner_view] == [(keep["id"], False), (hide["id"], True)]

    env.client(headers=OWNER).patch(f"/api/media/m_one/comments/{hide['id']}", json={"hidden": False})
    assert len(env.client().get("/api/media/m_one/comments").json()["items"]) == 2
    assert env.client(headers=OWNER).patch(f"/api/media/m_one/comments/{hide['id']}", json={"hidden": "yes"}).status_code == 400


def test_delete_comment_owner_or_author_only(env):
    env.media()
    author = env.client()
    mine = _comment(author, "/api/media/m_one", "mine").json()
    other = _comment(author, "/api/media/m_one", "also mine").json()

    stranger = env.client()
    r = stranger.delete(f"/api/media/m_one/comments/{mine['id']}")
    assert r.status_code == 403 and _code(r) == "forbidden"
    assert author.delete(f"/api/media/m_one/comments/{mine['id']}").status_code == 204
    assert env.client(headers=OWNER).delete(f"/api/media/m_one/comments/{other['id']}").status_code == 204
    assert env.comments() == {}
    assert author.delete(f"/api/media/m_one/comments/{mine['id']}").status_code == 404
    assert env.client(headers=OWNER).delete("/api/media/m_one/comments/c_bad").status_code == 404


def test_recent_comments_owner_only_newest_first(env):
    env.media()
    env.post()
    c = env.client()
    _comment(c, "/api/media/m_one", "first")
    second = _comment(c, "/api/posts/p_one", "second").json()
    env.client(headers=OWNER).patch(f"/api/posts/p_one/comments/{second['id']}", json={"hidden": True})

    assert env.client().get("/api/comments/recent").status_code == 401
    items = env.client(headers=OWNER).get("/api/comments/recent").json()["items"]
    assert [(i["body"], i["targetKind"], i["hidden"]) for i in items] == [("second", "post", True), ("first", "media", False)]
    assert items[0]["visitorId"]


# --------------------------------------------------------------------------- the private rule


def test_private_media_refuses_likes_and_comments_without_a_grant(env):
    env.media("m_priv")
    env.album("a_priv", True, "m_priv")
    c = env.client()
    for r in (c.get("/api/media/m_priv/likes"), c.put("/api/media/m_priv/likes"),
              c.get("/api/media/m_priv/comments"), _comment(c, "/api/media/m_priv")):
        assert r.status_code == 404 and _code(r) == "not_found"
    assert c.put("/api/media/m_priv/likes?share=ok-a_other").status_code == 404  # a token for another album
    assert env.likes() == {} and env.comments() == {}


def test_private_media_with_an_unlocked_share(env):
    env.media("m_priv")
    env.album("a_priv", True, "m_priv")
    c = env.client()
    r = c.put("/api/media/m_priv/likes?share=ok-a_priv")
    assert r.status_code == 200 and r.json()["count"] == 1
    assert r.headers["cache-control"] == "private, no-store" and r.headers["referrer-policy"] == "no-referrer"
    assert c.post("/api/media/m_priv/comments?share=ok-a_priv", json={"text": "hi"}).status_code == 201
    assert len(c.get("/api/media/m_priv/comments?share=ok-a_priv").json()["items"]) == 1
    locked = c.put("/api/media/m_priv/likes?share=locked-a_priv")
    assert locked.status_code == 401 and _code(locked) == "locked"
    # The owner needs no share.
    assert env.client(headers=OWNER).get("/api/media/m_priv/comments").status_code == 200


def test_media_in_a_public_album_too_is_public(env):
    env.media("m_both")
    env.album("a_priv", True, "m_both")
    env.album("a_pub", False, "m_both")
    assert env.client().put("/api/media/m_both/likes").status_code == 200


def test_media_not_ready_is_404_for_visitors(env):
    env.media("m_wip", status="processing")
    assert env.client().get("/api/media/m_wip/likes").status_code == 404
    assert env.client(headers=OWNER).get("/api/media/m_wip/likes").status_code == 200


def test_post_hidden_by_private_media(env):
    env.media("m_priv")
    env.album("a_priv", True, "m_priv")
    env.post("p_hidden", "", "m_priv")
    env.media("m_pub")
    env.post("p_shown", "", "m_pub")
    c = env.client()
    assert c.put("/api/posts/p_hidden/likes").status_code == 404
    assert c.put("/api/posts/p_hidden/likes?share=ok-a_priv").status_code == 404  # a grant covers the album only
    assert _comment(c, "/api/posts/p_hidden").status_code == 404
    assert c.put("/api/posts/p_shown/likes").status_code == 200
    assert env.client(headers=OWNER).put("/api/posts/p_hidden/likes").status_code == 200


def test_writes_from_another_origin_are_refused(env):
    env.media()
    c = env.client()
    r = c.put("/api/media/m_one/likes", headers={"origin": "https://evil.example"})
    assert r.status_code == 403 and _code(r) == "bad_origin"
    assert c.put("/api/media/m_one/likes", headers={"origin": "http://testserver"}).status_code == 200
