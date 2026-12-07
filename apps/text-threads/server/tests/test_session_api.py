"""server/routers/session.py and auth.session_of with the real wall check: python3 -m pytest apps/text-threads/server/tests"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import auth, main  # noqa: E402
from server.routers.session import safe_next  # noqa: E402

# Like the live one: words with spaces between them. The installer once stripped the spaces and nobody could sign in.
SECRET = "eight plain words make one long wall secret here"
HOST = "johnny.amberxai.com"
HUB = "https://axhub.example.com"


class FakeStore:
    def list_threads(self) -> list[dict]:
        return [{"id": 1, "name": "Johnny"}]


class FakeConfig:
    data_dir = "/nonexistent"
    public_url = f"https://{HOST}"


def wall_headers(role: str = "admin", user: str = "brett", secret: str = SECRET) -> dict:
    auth._wall()  # puts framework/python on sys.path
    from axf_server.wall import sign
    perms = "*" if role == "admin" else ""
    return {"X-Auth-User": user, "X-Auth-Role": role, "X-Auth-Perms": perms, "X-Auth-Via": "session",
            "X-Auth-Sig": sign(secret, user, role, perms, HOST, int(time.time()))}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    for k in ("TT_DEV_ADMIN", "TT_ADMIN_TOKEN", "TT_WEB_DIST"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("TT_TRUST_WALL", "1")
    monkeypatch.setenv("TT_WALL_SECRET", SECRET)
    monkeypatch.setenv("TT_WALL_HUB", HUB + "/")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>Text Threads</title>")
    app = main.create_app(config=FakeConfig(), store=FakeStore(), dist=dist)
    with TestClient(app, base_url=f"https://{HOST}", follow_redirects=False) as c:
        yield c


# ---------------------------------------------------------------- GET /api/session

def test_admin_session(client):
    r = client.get("/api/session", headers=wall_headers())
    assert r.status_code == 200
    assert r.json() == {"state": "admin", "admin": True, "name": "brett", "hubLogin": f"{HUB}/auth/login"}


def test_a_wall_secret_with_spaces_verifies_and_opens_the_admin_api(client):
    assert " " in SECRET
    assert client.get("/api/threads", headers=wall_headers()).status_code == 200


def test_signed_out_is_said_not_refused(client):
    r = client.get("/api/session")
    assert r.status_code == 200
    assert r.json() == {"state": "signed-out", "admin": False, "name": "", "hubLogin": f"{HUB}/auth/login"}


def test_hub_user_who_is_not_an_admin(client):
    body = client.get("/api/session", headers=wall_headers(role="user", user="gina")).json()
    assert (body["state"], body["admin"], body["name"]) == ("not-admin", False, "gina")
    assert client.get("/api/threads", headers=wall_headers(role="user", user="gina")).status_code == 403


def test_secret_without_its_spaces_is_unverified_not_signed_out(client, monkeypatch):
    """The live fault: the app held the hub's secret with the spaces stripped, so a real session failed its check."""
    monkeypatch.setenv("TT_WALL_SECRET", SECRET.replace(" ", ""))
    body = client.get("/api/session", headers=wall_headers()).json()
    assert (body["state"], body["admin"], body["name"]) == ("unverified", False, "")
    assert client.get("/api/threads", headers=wall_headers()).status_code == 401


def test_wall_switched_off_in_the_app_is_unverified(client, monkeypatch):
    monkeypatch.setenv("TT_TRUST_WALL", "0")
    assert client.get("/api/session", headers=wall_headers()).json()["state"] == "unverified"


def test_no_hub_configured_gives_no_hub_login(client, monkeypatch):
    monkeypatch.delenv("TT_WALL_HUB")
    assert client.get("/api/session").json()["hubLogin"] == ""
    monkeypatch.setenv("TT_WALL_HUB", "javascript:alert(1)")
    assert client.get("/api/session").json()["hubLogin"] == ""


def test_dev_admin(client, monkeypatch):
    monkeypatch.setenv("TT_DEV_ADMIN", "1")
    assert client.get("/api/session").json()["state"] == "admin"


# ---------------------------------------------------------------- GET /api/session/signin

def test_signin_sends_the_browser_back_to_the_page_it_asked_for(client):
    r = client.get("/api/session/signin", params={"next": "/threads/42?q=hi"}, headers=wall_headers())
    assert r.status_code == 303
    assert r.headers["location"] == "/threads/42?q=hi"
    assert r.headers["cache-control"] == "no-store"


def test_signin_without_next_goes_home(client):
    r = client.get("/api/session/signin")
    assert (r.status_code, r.headers["location"]) == (303, "/")


@pytest.mark.parametrize("bad", [
    "https://evil.example/", "//evil.example/", "/\\evil.example", "threads", "", "/a\nb", "/a\tb",
    "/api/session/signin", "/api/session/signin?next=/threads", "/api/session/signin/", "/" + "a" * 2001,
])
def test_signin_never_leaves_the_site_or_loops(client, bad):
    assert safe_next(bad) == "/"
    r = client.get("/api/session/signin", params={"next": bad})
    assert (r.status_code, r.headers["location"]) == (303, "/")


@pytest.mark.parametrize("good", ["/", "/threads", "/threads/7", "/imports/3?tab=threads", "/upload#top"])
def test_signin_keeps_a_path_on_this_site(good):
    assert safe_next(good) == good
