"""Tests for routes/share.py: private albums, share links, passwords and the unlock cookie.

The route module is loaded inside a synthetic package whose `store` and `deps` are in-memory stubs (the owner is the
`x-test-owner: 1` header), so these tests need neither axf-data nor the other route files. When routes/albums.py is
present it is loaded next to share.py, to check that a private album stays out of the public lists.
"""
from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

SERVER_DIR = Path(__file__).resolve().parents[1]
ROUTES_DIR = SERVER_DIR / "routes"
PKG = "xg_share_testpkg"
OWNER = {"x-test-owner": "1"}


class FakeTable:
    def __init__(self):
        self.rows: dict[str, dict] = {}

    def get(self, row_id):
        row = self.rows.get(row_id)
        return dict(row) if row else None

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


def _current_owner(request: Request):
    return "owner" if request.headers.get("x-test-owner") == "1" else None


def _require_owner(request: Request):
    if not _current_owner(request):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})
    return "owner"


class Env:
    def __init__(self, client, store, share, albums):
        self.client, self.store, self.share, self.albums = client, store, share, albums

    def album(self, album_id="a_one", title="Summer", private=False, **more):
        row = {"id": album_id, "title": title, "description": "", "private": private, "cover_media_id": None,
               "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z", **more}
        self.store.table("xg_albums").put(album_id, row)
        return row

    def stored_album(self, album_id="a_one"):
        return self.store.table("xg_albums").get(album_id)


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("XGALLERY_SHARE_SECRET", "test-share-secret-0123456789")
    monkeypatch.delenv("XGALLERY_PUBLIC_URL", raising=False)
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]
    pkg = types.ModuleType(PKG)
    pkg.__path__ = [str(SERVER_DIR)]
    routes = types.ModuleType(f"{PKG}.routes")
    routes.__path__ = [str(ROUTES_DIR)]
    fake_store = FakeStore()
    deps = types.ModuleType(f"{PKG}.deps")
    deps.current_owner, deps.require_owner = _current_owner, _require_owner
    sys.modules.update({PKG: pkg, f"{PKG}.routes": routes, f"{PKG}.store": fake_store, f"{PKG}.deps": deps})
    pkg.store, pkg.deps, pkg.routes = fake_store, deps, routes

    share = importlib.import_module(f"{PKG}.routes.share")
    share.limiter.reset()
    app = FastAPI()
    app.include_router(share.router)
    albums = None
    if (ROUTES_DIR / "albums.py").is_file():
        albums = importlib.import_module(f"{PKG}.routes.albums")
        app.include_router(albums.router)

    @app.get("/api/probe/{album_id}")
    def probe(album_id: str, request: Request):
        """What the album and media routes ask: may this request read this album?"""
        return {"allowed": share.share_allows(request, album_id)}

    yield Env(TestClient(app), fake_store, share, albums)
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]


def _code(r) -> str:
    body = r.json()
    detail = body.get("detail", body) if isinstance(body, dict) else {}
    return detail.get("code", "") if isinstance(detail, dict) else ""


def _make_private(env, album_id="a_one", **body):
    r = env.client.put(f"/api/albums/{album_id}/privacy", json={"private": True, **body}, headers=OWNER)
    assert r.status_code == 200, r.text
    return r.json()


def _no_secrets(payload) -> None:
    text = str(payload)
    for word in ("password_hash", "passwordHash", "nonce", "$argon2", "bcrypt"):
        assert word not in text


# --------------------------------------------------------------------------- a link without a password


def test_link_without_password_opens_the_album(env):
    env.album()
    privacy = _make_private(env)
    assert privacy["private"] is True and privacy["hasPassword"] is False
    assert len(privacy["shares"]) == 1  # turning private makes the first link
    _no_secrets(privacy)

    current = env.client.get("/api/albums/a_one/share", headers=OWNER).json()
    assert current["$axf"] == "xg-album-share@1"
    assert current["hasPassword"] is False and current["revoked"] is False
    token = current["token"]
    share_id, mac = token.split(".")
    assert share_id == privacy["shares"][0]["id"] and len(mac) == 43  # 32 random-looking bytes, base64url
    assert current["link"] == f"https://xgallery.amberxai.com/s/{token}"
    assert token not in str(env.store.tables["xg_shares"].rows)  # the token itself is never stored

    r = env.client.get(f"/api/shared/{token}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, no-store" and r.headers["referrer-policy"] == "no-referrer"
    body = r.json()
    assert body["state"] == "open" and body["needsPassword"] is False
    assert body["album"]["title"] == "Summer"

    assert env.client.get("/api/probe/a_one", params={"share": token}).json() == {"allowed": True}
    assert env.client.get("/api/probe/a_one").json() == {"allowed": False}


def test_token_opens_only_its_own_album_and_forgeries_fail(env):
    env.album()
    env.album("a_two", "Other", private=True)
    token = _make_private(env)["shares"][0]["token"]
    assert env.client.get("/api/probe/a_two", params={"share": token}).json() == {"allowed": False}
    share_id = token.split(".")[0]
    forged = f"{share_id}.{'A' * 43}"
    assert env.client.get(f"/api/shared/{forged}").status_code == 404
    assert env.client.get("/api/shared/not-a-token").status_code == 404
    assert env.client.get("/api/probe/a_one", params={"share": forged}).json() == {"allowed": False}


# --------------------------------------------------------------------------- wrong password


def test_wrong_password_keeps_the_album_locked(env):
    env.album()
    _make_private(env)
    r = env.client.post("/api/albums/a_one/share", json={"password": "open sesame"}, headers=OWNER)
    assert r.status_code == 200 and r.json()["hasPassword"] is True
    _no_secrets(r.json())
    assert str(env.stored_album()["password_hash"]).startswith(("$argon2", "bcrypt-sha256$"))
    token = r.json()["token"]

    locked = env.client.get(f"/api/shared/{token}").json()
    assert locked["state"] == "locked" and locked["needsPassword"] is True
    assert locked["album"] == {"title": "Summer"}  # no items, no cover, no counts until unlocked

    probe = env.client.get("/api/probe/a_one", params={"share": token})
    assert probe.status_code == 401 and _code(probe) == "locked"

    wrong = env.client.post(f"/api/shared/{token}/unlock", json={"password": "open sesam"})
    assert wrong.status_code == 401 and _code(wrong) == "bad_password"
    assert not any(c.startswith("xg_unlock_") for c in wrong.headers.get_list("set-cookie"))
    assert env.client.get(f"/api/shared/{token}").json()["state"] == "locked"

    right = env.client.post(f"/api/shared/{token}/unlock", json={"password": "open sesame"})
    assert right.status_code == 200 and right.json()["state"] == "open"
    cookie = right.headers["set-cookie"]
    assert cookie.startswith(f"xg_unlock_{token.split('.')[0]}=") and "HttpOnly" in cookie and "Path=/api" in cookie
    assert env.client.get(f"/api/shared/{token}").json()["state"] == "open"
    assert env.client.get("/api/probe/a_one", params={"share": token}).json() == {"allowed": True}

    # A new password voids every unlock made before it.
    env.client.put("/api/albums/a_one/privacy", json={"password": "another one"}, headers=OWNER)
    assert env.client.get(f"/api/shared/{token}").json()["state"] == "locked"


def test_unlock_is_rate_limited_per_link_and_address(env):
    env.album()
    _make_private(env, password="open sesame")
    token = env.client.get("/api/albums/a_one/share", headers=OWNER).json()["token"]
    here = {"x-forwarded-for": "198.51.100.7"}
    for _ in range(5):
        assert env.client.post(f"/api/shared/{token}/unlock", json={"password": "nope"}, headers=here).status_code == 401
    r = env.client.post(f"/api/shared/{token}/unlock", json={"password": "open sesame"}, headers=here)
    assert r.status_code == 429 and _code(r) == "rate_limited"
    assert int(r.headers["retry-after"]) > 0 and r.json()["detail"]["retryAfterMs"] > 0
    elsewhere = {"x-forwarded-for": "203.0.113.9"}
    assert env.client.post(f"/api/shared/{token}/unlock", json={"password": "open sesame"}, headers=elsewhere).status_code == 200


def test_password_needs_a_private_album(env):
    env.album()
    r = env.client.put("/api/albums/a_one/privacy", json={"password": "open sesame"}, headers=OWNER)
    assert r.status_code == 409 and _code(r) == "not_private"
    r = env.client.post("/api/albums/a_one/share", json={}, headers=OWNER)
    assert r.status_code == 409 and _code(r) == "not_private"
    r = env.client.put("/api/albums/a_one/privacy", json={"private": True, "password": "abc"}, headers=OWNER)
    assert r.status_code == 400 and _code(r) == "invalid"


# --------------------------------------------------------------------------- revoked link


def test_revoked_link_never_works_again(env):
    env.album()
    old = _make_private(env)["shares"][0]["token"]
    r = env.client.delete("/api/albums/a_one/share", headers=OWNER)
    assert r.status_code == 200
    rotated = r.json()
    assert rotated["token"] and rotated["token"] != old and rotated["revoked"] is False

    gone = env.client.get(f"/api/shared/{old}")
    assert gone.status_code == 404 and _code(gone) == "not_found"
    assert env.client.post(f"/api/shared/{old}/unlock", json={"password": "x"}).status_code == 404
    assert env.client.get("/api/probe/a_one", params={"share": old}).json() == {"allowed": False}
    assert env.client.get(f"/api/shared/{rotated['token']}").status_code == 200

    shares = env.client.get("/api/albums/a_one/privacy", headers=OWNER).json()["shares"]
    revoked = [s for s in shares if s["revoked"]]
    assert len(revoked) == 1 and revoked[0]["token"] == "" and revoked[0]["revokedAt"]

    # Revoking one link by id; only revoke, no rotation.
    live_id = rotated["share"]["id"]
    assert env.client.delete(f"/api/albums/a_one/privacy/shares/{live_id}", headers=OWNER).status_code == 204
    assert env.client.get(f"/api/shared/{rotated['token']}").status_code == 404
    after = env.client.get("/api/albums/a_one/share", headers=OWNER).json()
    assert after["revoked"] is True and after["link"] == ""


def test_owner_routes_need_the_owner(env):
    env.album()
    for method, path in [("get", "/api/albums/a_one/privacy"), ("put", "/api/albums/a_one/privacy"),
                         ("get", "/api/albums/a_one/share"), ("post", "/api/albums/a_one/share"),
                         ("delete", "/api/albums/a_one/share"), ("post", "/api/albums/a_one/privacy/shares")]:
        kw = {"json": {"private": True}} if method in ("put", "post") else {}
        assert getattr(env.client, method)(path, **kw).status_code == 401, path
    assert env.stored_album()["private"] is False


def test_writes_from_another_origin_are_refused(env):
    env.album()
    r = env.client.put("/api/albums/a_one/privacy", json={"private": True},
                       headers={**OWNER, "origin": "https://evil.example"})
    assert r.status_code == 403 and _code(r) == "bad_origin"
    ok = env.client.put("/api/albums/a_one/privacy", json={"private": True},
                        headers={**OWNER, "origin": "http://testserver"})
    assert ok.status_code == 200


def test_turning_private_counts_the_posts_it_hides(env):
    env.album()
    env.store.table("xg_album_items").put("a_one/m_1", {"album_id": "a_one", "media_id": "m_1", "kind": "photo", "position": 0})
    env.store.table("xg_post_media").put("p_1/m_1", {"post_id": "p_1", "media_id": "m_1", "position": 0})
    env.store.table("xg_post_media").put("p_2/m_9", {"post_id": "p_2", "media_id": "m_9", "position": 0})
    assert _make_private(env)["hiddenPosts"] == 1
    public = env.client.put("/api/albums/a_one/privacy", json={"private": False}, headers=OWNER).json()
    assert public["private"] is False and public["hiddenPosts"] == 0


# --------------------------------------------------------------------------- private albums stay out of public lists


def test_private_album_absent_from_public_lists(env):
    if env.albums is None:
        pytest.skip("routes/albums.py is not in this tree")
    env.album("a_pub", "Public", created_at="2026-12-02T00:00:00.000Z")
    env.album("a_one", "Secret")
    token = _make_private(env)["shares"][0]["token"]

    visitor = env.client.get("/api/albums").json()
    assert [a["id"] for a in visitor["items"]] == ["a_pub"]
    assert "Secret" not in str(visitor)
    owner = env.client.get("/api/albums", headers=OWNER).json()
    assert {a["id"] for a in owner["items"]} == {"a_pub", "a_one"}

    assert env.client.get("/api/albums/a_one").status_code == 404
    assert env.client.get("/api/albums/a_one/items").status_code == 404
    shared = env.client.get("/api/albums/a_one", params={"share": token})
    assert shared.status_code == 200 and shared.json()["title"] == "Secret"
    env.client.delete("/api/albums/a_one/share", params={"rotate": "0"}, headers=OWNER)
    assert env.client.get("/api/albums/a_one", params={"share": token}).status_code == 404
