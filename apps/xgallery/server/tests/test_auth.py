"""Owner login: /api/auth/login | logout | me (server/routes/auth.py).

The route file imports `..deps` (session signing, `current_owner`), which the server scaffold owns. These tests load
the route against a small local stand-in for `deps` with the same names, inside a throwaway package, so they run on
their own and never touch the real module.
"""
from __future__ import annotations

import hashlib
import hmac
import importlib.util
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, Request, Response
from fastapi.testclient import TestClient

ROUTE_FILE = Path(__file__).resolve().parents[1] / "routes" / "auth.py"
PKG = "xg_auth_under_test"
PASSWORD = "correct horse battery staple"


def _stub_deps() -> types.ModuleType:
    """Stand-in for server/deps.py: the same names, an HMAC-signed owner cookie."""
    deps = types.ModuleType(f"{PKG}.deps")
    token = "owner." + hmac.new(b"test-secret", b"owner", hashlib.sha256).hexdigest()

    def start_owner_session(request: Request, response: Response) -> None:
        response.set_cookie(deps.SESSION_COOKIE, token, max_age=3600, httponly=True, samesite="lax",
                            secure=request.url.scheme == "https", path="/")

    def end_owner_session(response: Response) -> None:
        response.delete_cookie(deps.SESSION_COOKIE, path="/")

    def current_owner(request: Request) -> str | None:
        return "owner" if hmac.compare_digest(request.cookies.get(deps.SESSION_COOKIE, ""), token) else None

    deps.SESSION_COOKIE = "xg_session"
    deps.start_owner_session = start_owner_session
    deps.end_owner_session = end_owner_session
    deps.current_owner = current_owner
    return deps


def _load_auth() -> types.ModuleType:
    for name in (PKG, f"{PKG}.routes"):
        pkg = types.ModuleType(name)
        pkg.__path__ = []
        sys.modules[name] = pkg
    sys.modules[f"{PKG}.deps"] = _stub_deps()
    spec = importlib.util.spec_from_file_location(f"{PKG}.routes.auth", ROUTE_FILE)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


auth = _load_auth()
HASH = auth.hash_password(PASSWORD)


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv(auth.HASH_ENV, HASH)
    monkeypatch.delenv("XGALLERY_LOGIN_MAX_ATTEMPTS", raising=False)
    monkeypatch.delenv("XGALLERY_LOGIN_WINDOW_SECONDS", raising=False)
    auth.limiter.reset()
    app = FastAPI()
    app.include_router(auth.router)
    # https: the session cookie is Secure, so the client only sends it back over TLS
    return TestClient(app, base_url="https://testserver")


def _login(client: TestClient, password: str, **kw):
    return client.post("/api/auth/login", json={"password": password}, **kw)


# ---------------------------------------------------------------- password hash

def test_hash_round_trip_and_salt():
    assert auth.verify_password(PASSWORD, HASH)
    assert not auth.verify_password(PASSWORD + "x", HASH)
    assert auth.hash_password(PASSWORD) != HASH  # fresh salt every time
    assert PASSWORD not in HASH


def test_pbkdf2_hash_is_accepted():
    salt = b"0123456789abcdef"
    key = hashlib.pbkdf2_hmac("sha256", PASSWORD.encode(), salt, 1000)
    stored = f"pbkdf2_sha256$1000${auth._b64(salt)}${auth._b64(key)}"
    assert auth.verify_password(PASSWORD, stored)
    assert not auth.verify_password("nope", stored)


@pytest.mark.parametrize("stored", ["", "plain", PASSWORD, "scrypt$16384$8$1$$", "scrypt$x$8$1$AAAA$AAAA", "md5$1$a$b", "scrypt$16384$8$1$!!$!!"])
def test_malformed_hash_matches_nothing(stored: str):
    assert not auth.verify_password(PASSWORD, stored)
    assert not auth.verify_password("", stored)


# ---------------------------------------------------------------- login / me / logout

def test_me_is_false_without_a_session(client: TestClient):
    r = client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json() == {"owner": False}
    assert r.headers["cache-control"] == "no-store"


def test_login_sets_the_signed_session_cookie(client: TestClient):
    r = _login(client, PASSWORD)
    assert r.status_code == 200
    assert r.json() == {"owner": True}
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("xg_session=")
    low = cookie.lower()
    assert "httponly" in low and "secure" in low and "samesite=lax" in low and "path=/" in low
    assert "max-age=" in low
    assert PASSWORD not in cookie
    assert client.get("/api/auth/me").json() == {"owner": True}


def test_wrong_password_is_refused_and_sets_no_cookie(client: TestClient):
    r = _login(client, "wrong")
    assert r.status_code == 401
    assert r.json()["detail"]["code"] == "bad_password"
    assert "set-cookie" not in r.headers
    assert client.get("/api/auth/me").json() == {"owner": False}


def test_missing_or_bad_body_is_a_422(client: TestClient):
    assert client.post("/api/auth/login", json={}).status_code == 422
    assert client.post("/api/auth/login", json={"password": 5}).status_code == 422
    assert client.post("/api/auth/login", content=b"password=x").status_code == 422


def test_oversized_password_is_refused_without_hashing(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(auth, "verify_password", lambda *_: pytest.fail("hashed an oversized password"))
    assert _login(client, "a" * (auth.MAX_PASSWORD_CHARS + 1)).status_code == 401


def test_login_is_off_when_no_hash_is_configured(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv(auth.HASH_ENV)
    for password in (PASSWORD, ""):
        r = _login(client, password)
        assert r.status_code == 503
        assert r.json()["detail"]["code"] == "owner_not_configured"
        assert "set-cookie" not in r.headers


def test_a_forged_cookie_is_not_the_owner(client: TestClient):
    client.cookies.set("xg_session", "owner.deadbeef")
    assert client.get("/api/auth/me").json() == {"owner": False}


def test_logout_clears_the_session(client: TestClient):
    _login(client, PASSWORD)
    r = client.post("/api/auth/logout")
    assert r.status_code == 200
    assert r.json() == {"owner": False}
    low = r.headers["set-cookie"].lower()
    assert low.startswith('xg_session="";') or low.startswith("xg_session=;")
    assert "max-age=0" in low
    assert client.get("/api/auth/me").json() == {"owner": False}


def test_logout_without_a_session_is_fine(client: TestClient):
    assert client.post("/api/auth/logout").json() == {"owner": False}


def test_login_and_logout_are_post_only(client: TestClient):
    assert client.get("/api/auth/login").status_code == 405
    assert client.get("/api/auth/logout").status_code == 405


# ---------------------------------------------------------------- rate limit

def test_failed_logins_are_rate_limited_even_for_the_right_password(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "3")
    for _ in range(3):
        assert _login(client, "wrong").status_code == 401
    r = _login(client, PASSWORD)
    assert r.status_code == 429
    assert r.json()["detail"]["code"] == "rate_limited"
    assert 1 <= int(r.headers["retry-after"]) <= 900
    assert "set-cookie" not in r.headers


def test_a_locked_out_client_does_not_reach_the_hash(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "1")
    assert _login(client, "wrong").status_code == 401
    monkeypatch.setattr(auth, "verify_password", lambda *_: pytest.fail("hashed while locked out"))
    assert _login(client, "wrong").status_code == 429


def test_the_limit_is_per_client_address(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "2")
    one, two = {"x-forwarded-for": "203.0.113.1"}, {"x-forwarded-for": "203.0.113.2"}
    for _ in range(2):
        assert _login(client, "wrong", headers=one).status_code == 401
    assert _login(client, PASSWORD, headers=one).status_code == 429
    assert _login(client, PASSWORD, headers=two).status_code == 200


def test_a_spoofed_forwarded_prefix_does_not_dodge_the_limit(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "2")
    for i in range(2):  # the caller rotates the part it controls; the proxy's own hop stays the same
        assert _login(client, "wrong", headers={"x-forwarded-for": f"10.0.0.{i}, 203.0.113.9"}).status_code == 401
    assert _login(client, PASSWORD, headers={"x-forwarded-for": "10.0.0.77, 203.0.113.9"}).status_code == 429


def test_a_good_login_clears_the_clients_failures(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "3")
    for _ in range(2):
        assert _login(client, "wrong").status_code == 401
    assert _login(client, PASSWORD).status_code == 200
    for _ in range(2):
        assert _login(client, "wrong").status_code == 401
    assert _login(client, PASSWORD).status_code == 200


def test_the_overall_cap_holds_when_addresses_rotate(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "2")
    limiter = auth.LoginLimiter()
    for i in range(2 * limiter.GLOBAL_FACTOR):
        assert limiter.retry_after(f"c{i}", now=100.0) == 0
        limiter.fail(f"c{i}", now=100.0)
    assert limiter.retry_after("fresh", now=101.0) > 0


def test_the_window_slides(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("XGALLERY_LOGIN_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("XGALLERY_LOGIN_WINDOW_SECONDS", "60")
    limiter = auth.LoginLimiter()
    limiter.fail("a", now=0.0)
    limiter.fail("a", now=10.0)
    assert limiter.retry_after("a", now=20.0) == 40
    assert limiter.retry_after("a", now=59.5) == 1
    assert limiter.retry_after("a", now=60.5) == 0  # the first failure aged out
    limiter.fail("a", now=61.0)
    assert limiter.retry_after("a", now=61.0) == 9


# ---------------------------------------------------------------- with the real deps.py, the way main.py loads routes

REAL_DEPS = ROUTE_FILE.parents[1] / "deps.py"


@pytest.mark.skipif(not REAL_DEPS.exists(), reason="server/deps.py is not in this checkout")
def test_round_trip_with_the_real_deps(monkeypatch: pytest.MonkeyPatch):
    """`routes.auth` imported top-level (server/ on sys.path, as main.py does) against the real session signing."""
    monkeypatch.syspath_prepend(str(REAL_DEPS.parent))
    for name in ("deps", "routes", "routes.auth"):
        monkeypatch.delitem(sys.modules, name, raising=False)
    monkeypatch.setenv("XGALLERY_SECRET", "s" * 32)
    real = importlib.import_module("routes.auth")
    monkeypatch.setenv(real.HASH_ENV, HASH)
    real.limiter.reset()
    app = FastAPI()
    app.include_router(real.router)
    client = TestClient(app, base_url="https://testserver")
    assert client.get("/api/auth/me").json() == {"owner": False}
    assert _login(client, "wrong").status_code == 401
    r = _login(client, PASSWORD)
    assert r.status_code == 200
    low = r.headers["set-cookie"].lower()
    assert "httponly" in low and "secure" in low and "samesite=lax" in low
    assert client.get("/api/auth/me").json() == {"owner": True}
    forged = TestClient(app, base_url="https://testserver", cookies={"xg_session": "forged.token"})
    assert forged.get("/api/auth/me").json() == {"owner": False}
    assert client.post("/api/auth/logout").json() == {"owner": False}
    assert client.get("/api/auth/me").json() == {"owner": False}
