"""server/main.py with a temp routers package and a fake store: python3 -m pytest apps/text-threads/server/tests"""
from __future__ import annotations

import importlib
import sys
import textwrap
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import auth, main  # noqa: E402

SECRET = "s3cret-shared-with-axhub-0123456789abcdef"
HOST = "johnny.amberxai.com"


class FakeStore:
    def __init__(self) -> None:
        self.closed = False

    def list_threads(self) -> list[dict]:
        return [{"id": "t1", "name": "Johnny"}]

    def close(self) -> None:
        self.closed = True


class FakeConfig:
    data_dir = "/nonexistent"


ROUTERS = {
    "__init__.py": "",
    "b_threads.py": """
        from fastapi import APIRouter, Depends
        def build_router(ctx):
            r = APIRouter(prefix="/api/threads", dependencies=[Depends(ctx.require_admin)])
            @r.get("")
            def threads():
                return ctx.store.list_threads()
            @r.post("")
            def make():
                return {"made": True}
            return r
        """,
    "a_share.py": """
        from fastapi import APIRouter
        def build_router(ctx):
            r = APIRouter()
            @r.get("/api/share/{token}")
            def share(token: str):
                return {"token": token, "data_dir": ctx.config.data_dir}
            return r
        """,
    "helper.py": "VALUE = 1\n",
    "_private.py": "raise RuntimeError('underscore modules are never imported')\n",
}


def make_package(tmp_path: Path, name: str, files: dict[str, str]) -> str:
    pkg = tmp_path / name
    pkg.mkdir()
    for fname, body in files.items():
        (pkg / fname).write_text(textwrap.dedent(body))
    return name


@pytest.fixture()
def env(tmp_path, monkeypatch):
    for k in ("TT_DEV_ADMIN", "TT_TRUST_WALL", "TT_WALL_SECRET", "TT_ADMIN_TOKEN", "TT_WEB_DIST"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.syspath_prepend(str(tmp_path))
    importlib.invalidate_caches()
    yield monkeypatch
    for mod in [m for m in sys.modules if m.startswith("tt_routers")]:
        del sys.modules[mod]


@pytest.fixture()
def dist(tmp_path):
    d = tmp_path / "dist"
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text("<!doctype html><title>Text Threads</title>")
    (d / "assets" / "app-abc.js").write_text("console.log(1)")
    (d / "favicon.svg").write_text("<svg/>")
    (tmp_path / "secret.txt").write_text("private")
    return d


@pytest.fixture()
def store():
    return FakeStore()


@pytest.fixture()
def client(env, tmp_path, dist, store):
    pkg = make_package(tmp_path, "tt_routers_ok", ROUTERS)
    app = main.create_app(config=FakeConfig(), store=store, routers_package=pkg, dist=dist)
    with TestClient(app, base_url=f"https://{HOST}") as c:
        yield c


def wall_headers(role: str = "admin", user: str = "brett", perms: str = "*", host: str = HOST, secret: str = SECRET) -> dict:
    auth._wall()  # puts framework/python on sys.path
    from axf_server.wall import sign
    return {"X-Auth-User": user, "X-Auth-Role": role, "X-Auth-Perms": perms, "X-Auth-Via": "session",
            "X-Auth-Sig": sign(secret, user, role, perms, host, int(time.time()))}


# ---------------------------------------------------------------- startup and discovery

def test_health_lists_discovered_routers(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "service": "text-threads", "routers": ["a_share", "b_threads"]}


def test_ctx_carries_store_config_and_require_admin(client, store):
    ctx = client.app.state.ctx
    assert ctx.store is store and isinstance(ctx.config, FakeConfig) and ctx.require_admin is auth.require_admin


def test_router_gets_config_through_ctx(client):
    assert client.get("/api/share/tok123").json() == {"token": "tok123", "data_dir": "/nonexistent"}


def test_broken_router_stops_the_start(env, tmp_path, dist):
    pkg = make_package(tmp_path, "tt_routers_bad", {"__init__.py": "", "boom.py": "raise RuntimeError('boom')\n"})
    with pytest.raises(RuntimeError, match="boom"):
        main.create_app(config=FakeConfig(), store=FakeStore(), routers_package=pkg, dist=dist)


def test_store_closed_on_shutdown(client, store):
    assert store.closed is False
    client.__exit__(None, None, None)
    assert store.closed is True
    client.__enter__()


def test_config_and_store_come_from_siblings_when_not_given(env, tmp_path, dist):
    """The uvicorn path: no parts handed in, so the real server.config reads the environment (only the store is faked)."""
    from server import config as config_module

    made = {}

    def open_store(config):
        made["config"] = config
        return FakeStore()

    store_module = type(sys)("server.store")
    store_module.open_store = open_store
    env.setitem(sys.modules, "server.store", store_module)
    env.setenv("TT_DATA_DIR", str(tmp_path / "data"))
    env.setenv("TT_DATABASE_URL", "postgresql://tt:pw@db:5432/tt")
    env.setenv("TT_PUBLIC_URL", "https://threads.example.com/")
    config_module.get_config.cache_clear()
    pkg = make_package(tmp_path, "tt_routers_empty", {"__init__.py": ""})
    try:
        app = main.create_app(routers_package=pkg, dist=dist)
    finally:
        config_module.get_config.cache_clear()
    config = app.state.ctx.config
    assert isinstance(config, config_module.Config) and made["config"] is config
    assert config.data_dir == (tmp_path / "data").resolve() and config.database_url == "postgresql://tt:pw@db:5432/tt"
    assert config.public_url == "https://threads.example.com"
    assert isinstance(app.state.ctx.store, FakeStore) and app.state.routers == []


def test_uvicorn_app_attribute_builds_the_real_app(env, tmp_path, dist):
    """`uvicorn server.main:app`: the module attribute builds the app from the environment, with the real routers."""
    from server import config as config_module

    store_module = type(sys)("server.store")
    store_module.open_store = lambda config: FakeStore()
    env.setitem(sys.modules, "server.store", store_module)
    env.setenv("TT_DATA_DIR", str(tmp_path / "data"))
    env.setenv("TT_WEB_DIST", str(dist))
    env.setattr(main, "_app", None)
    config_module.get_config.cache_clear()
    try:
        app = main.app
        assert main.app is app  # built once
    finally:
        config_module.get_config.cache_clear()
    assert isinstance(app.state.ctx.config, config_module.Config)
    with TestClient(app) as c:
        r = c.get("/api/health")
        assert r.status_code == 200 and r.json()["ok"] is True and r.json()["routers"]
        assert "Text Threads" in c.get("/").text


def test_real_routers_package_is_importable():
    assert importlib.import_module("server.routers").__doc__


# ---------------------------------------------------------------- admin

def test_admin_route_refused_without_identity(client):
    assert client.get("/api/threads").status_code == 401


def test_unsigned_identity_headers_are_refused(client, env):
    env.setenv("TT_TRUST_WALL", "1")
    env.setenv("TT_WALL_SECRET", SECRET)
    h = {"X-Auth-User": "brett", "X-Auth-Role": "admin", "X-Auth-Perms": "*", "X-Auth-Via": "session"}
    assert client.get("/api/threads", headers=h).status_code == 401
    assert client.get("/api/threads", headers={**h, "X-Auth-Sig": "v1.1.deadbeef"}).status_code == 401
    assert client.get("/api/threads", headers=wall_headers(secret="x" * 40)).status_code == 401
    assert client.get("/api/threads", headers=wall_headers(host="evil.example.com")).status_code == 401


def test_signed_admin_is_accepted(client, env):
    env.setenv("TT_TRUST_WALL", "1")
    env.setenv("TT_WALL_SECRET", SECRET)
    r = client.get("/api/threads", headers=wall_headers())
    assert r.status_code == 200 and r.json() == [{"id": "t1", "name": "Johnny"}]


def test_signed_headers_ignored_while_wall_is_off(client, env):
    env.setenv("TT_WALL_SECRET", SECRET)  # no TT_TRUST_WALL
    assert client.get("/api/threads", headers=wall_headers()).status_code == 401


def test_signed_user_is_forbidden(client, env):
    env.setenv("TT_TRUST_WALL", "1")
    env.setenv("TT_WALL_SECRET", SECRET)
    assert client.get("/api/threads", headers=wall_headers(role="user", user="conrad", perms="")).status_code == 403


def test_admin_write_needs_own_origin(client, env):
    env.setenv("TT_TRUST_WALL", "1")
    env.setenv("TT_WALL_SECRET", SECRET)
    assert client.post("/api/threads", headers=wall_headers()).status_code == 403
    assert client.post("/api/threads", headers={**wall_headers(), "Origin": "https://evil.example.com"}).status_code == 403
    assert client.post("/api/threads", headers={**wall_headers(), "Origin": f"https://{HOST}"}).json() == {"made": True}


def test_dev_admin_env(client, env):
    env.setenv("TT_DEV_ADMIN", "1")
    assert client.get("/api/threads").status_code == 200
    env.setenv("TT_DEV_ADMIN", "true")
    assert client.get("/api/threads").status_code == 401


def test_admin_token(client, env):
    token = "t" * 32
    env.setenv("TT_ADMIN_TOKEN", token)
    assert client.get("/api/threads", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    assert client.get("/api/threads", headers={"Authorization": "Bearer wrong"}).status_code == 401
    env.setenv("TT_ADMIN_TOKEN", "short")
    assert client.get("/api/threads", headers={"Authorization": "Bearer short"}).status_code == 401


# ---------------------------------------------------------------- web app, SPA fallback, noindex

def test_index_and_spa_fallback(client):
    for path in ("/", "/threads/t1", "/upload", "/s/abcDEF123"):
        r = client.get(path)
        assert r.status_code == 200 and "Text Threads" in r.text, path
        assert r.headers["content-type"].startswith("text/html")


def test_static_files_served(client):
    r = client.get("/assets/app-abc.js")
    assert r.status_code == 200 and r.text == "console.log(1)" and "immutable" in r.headers["cache-control"]
    assert client.get("/favicon.svg").text == "<svg/>"
    assert client.get("/assets/gone.js").status_code == 404


def test_nothing_outside_dist(client):
    for path in ("/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"):
        r = client.get(path)
        assert "private" not in r.text, path


def test_share_path_never_serves_a_file(client, dist):
    (dist / "s").mkdir()
    (dist / "s" / "tok").write_text("a file")
    assert "Text Threads" in client.get("/s/tok").text


def test_unknown_api_is_404_not_the_app(client):
    for path in ("/api/nope", "/api", "/api/"):
        r = client.get(path)
        assert r.status_code == 404 and "Text Threads" not in r.text, path
    assert client.post("/api/nope").status_code == 404


def test_noindex_on_every_answer(client):
    assert client.get("/s/abcDEF123").headers["x-robots-tag"] == "noindex, nofollow"
    assert client.get("/api/share/tok").headers["x-robots-tag"] == "noindex, nofollow"
    assert client.get("/api/share/tok/missing").headers["x-robots-tag"] == "noindex, nofollow"  # 404s too
    assert client.get("/").headers["x-robots-tag"] == "noindex, nofollow"  # the splash a signed-out visitor loads
    assert client.get("/threads").headers["x-robots-tag"] == "noindex, nofollow"
    assert client.get("/api/health").headers["x-robots-tag"] == "noindex, nofollow"


def test_missing_build_answers_503(env, tmp_path):
    pkg = make_package(tmp_path, "tt_routers_nodist", {"__init__.py": ""})
    app = main.create_app(config=FakeConfig(), store=FakeStore(), routers_package=pkg, dist=tmp_path / "nope")
    with TestClient(app) as c:
        assert c.get("/").status_code == 503
        assert c.get("/api/health").status_code == 200


def test_app_attribute_is_lazy(env, tmp_path, dist):
    assert "app" not in vars(main)
    with pytest.raises(AttributeError):
        main.nope  # noqa: B018
