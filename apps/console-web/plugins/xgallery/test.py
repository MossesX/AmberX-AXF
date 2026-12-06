#!/usr/bin/env python3
"""Self-test for the X Gallery console plugin's server part. No network: the outbound transport is a fake app.

    python3 apps/console-web/plugins/xgallery/test.py

  relay     GET and POST passthrough for media, albums, posts and comments: path, query, body and content type reach
            the app unchanged, the service token goes out as a bearer and never comes back, cookies do not cross,
            `_method` turns a POST into PATCH / PUT / DELETE (a DELETE needs confirm), dot segments and oversize
            bodies are refused, a dead app is a 502
  status    up / down, the app's own health flags, owner or visitor, counts from `total` and from counted pages
  health    the systems check item's plain messages, its registration with the auto-fix, the restart through Coolify
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONSOLE_SERVER = HERE.parents[1] / "server"
os.environ["AXF_XGALLERY_NO_HEALTH"] = "1"
for k in [k for k in os.environ if k.startswith("XGALLERY_") or k.startswith("COOLIFY_")]:
    os.environ.pop(k)
sys.path.insert(0, str(CONSOLE_SERVER))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import axf_framework  # noqa: E402,F401
from axf_server import http as axf_http  # noqa: E402
import plugin_services  # noqa: E402

spec = importlib.util.spec_from_file_location("xgallery_plugin", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules["xgallery_plugin"] = mod
spec.loader.exec_module(mod)
routes = sys.modules["xgallery_plugin.routes"]

TOKEN = "svc-token-for-tests-0123456789"
passed = 0


def check(cond: bool, what: str) -> None:
    global passed
    if not cond:
        raise AssertionError(what)
    passed += 1


class FakeApp:
    """The gallery, as far as the plugin can tell."""

    def __init__(self) -> None:
        self.seen: list[axf_http.Request] = []
        self.down = False
        self.health = {"ok": True, "app": "xgallery", "routes": ["media"], "data": True, "secret": True, "web": True}
        self.owner_tokens = {TOKEN}
        self.media = [{"id": f"m{i}"} for i in range(250)]
        self.restarts = 0
        self.coolify_status = 200

    def __call__(self, req: axf_http.Request) -> axf_http.Response:
        self.seen.append(req)
        if "/api/v1/applications/" in req.url:
            self.restarts += 1
            return self.json(self.coolify_status, {"message": "Restart request queued."}, req)
        if self.down:
            raise OSError("connection refused")
        path, _, query = req.url.split("/api/", 1)[1].partition("?")
        q = dict(p.split("=", 1) for p in query.split("&") if "=" in p)
        owner = req.headers.get("Authorization", "")[7:] in self.owner_tokens
        if path == "health":
            return self.json(200, self.health, req)
        if path == "auth/me":
            return self.json(200, {"owner": owner}, req)
        if req.method == "GET" and path == "media":
            start = int(q.get("after") or 0)
            page = self.media[start:start + int(q.get("limit") or 30)]
            nxt = str(start + len(page)) if start + len(page) < len(self.media) else ""
            return self.json(200, {"$axf": "xg-list@1", "items": page, "next": nxt}, req)
        if req.method == "GET" and path in ("albums", "posts", "comments/recent"):
            return self.json(200, {"$axf": "xg-list@1", "items": [], "next": "", "total": {"albums": 4, "posts": 9, "comments/recent": 31}[path]}, req)
        if req.method == "DELETE":
            return axf_http.Response(204, {}, b"", req.url)
        return self.json(201 if req.method == "POST" else 200, {"method": req.method, "path": path, "query": query, "owner": owner,
                                                                  "bytes": len(req.body or b""), "ctype": req.headers.get("Content-Type", "")}, req)

    @staticmethod
    def json(status: int, body: dict, req: axf_http.Request) -> axf_http.Response:
        return axf_http.Response(status, {"Content-Type": "application/json", "Set-Cookie": "xg_session=leak", "ETag": '"e1"'}, json.dumps(body).encode(), req.url)


fake = FakeApp()
routes.transport = fake
os.environ["XGALLERY_SERVICE_TOKEN"] = TOKEN
api = FastAPI()
api.include_router(routes.router, prefix="/p")
client = TestClient(api)


def test_relay() -> None:
    r = client.get("/p/albums/a1/items?kind=video&limit=5")
    check(r.status_code == 200 and r.json()["path"] == "albums/a1/items" and r.json()["query"] == "kind=video&limit=5", "GET keeps path and query")
    check(r.json()["owner"] is True and fake.seen[-1].headers["Authorization"] == f"Bearer {TOKEN}", "the service token goes out as a bearer")
    check(fake.seen[-1].url.startswith("https://xgallery.amberxai.com/api/"), "default app address")
    check("set-cookie" not in r.headers and r.headers.get("etag") == '"e1"' and TOKEN not in r.text, "cookies do not cross, the token never comes back")
    check(client.get("/p/comments").json()["total"] == 31, "GET comments reads comments/recent")
    r = client.post("/p/posts", json={"text": "hello"})
    check(r.status_code == 201 and r.json()["method"] == "POST" and r.json()["path"] == "posts" and r.json()["ctype"] == "application/json", "POST JSON")
    check(json.loads(fake.seen[-1].body) == {"text": "hello"}, "the body is passed byte for byte")
    r = client.post("/p/media", files={"file": ("a.jpg", b"\xff\xd8\xff" + b"x" * 100, "image/jpeg")}, data={"caption": "c"})
    check(r.status_code == 201 and r.json()["ctype"].startswith("multipart/form-data; boundary=") and b"a.jpg" in fake.seen[-1].body, "multipart upload is relayed")
    r = client.post("/p/media/m1?_method=PATCH", json={"caption": "new"})
    check(r.status_code == 200 and r.json()["method"] == "PATCH" and r.json()["query"] == "", "_method=PATCH, not sent on")
    check(client.post("/p/albums/a1/items/order?_method=put", json={"mediaIds": []}).json()["method"] == "PUT", "_method=PUT")
    check(client.post("/p/media/m1?_method=DELETE").status_code == 400, "a delete needs confirm")
    n = len(fake.seen)
    check(client.post("/p/media/m1?_method=DELETE&confirm=true").status_code == 204 and fake.seen[-1].method == "DELETE" and len(fake.seen) == n + 1, "confirmed delete")
    check(client.post("/p/media?_method=TRACE").status_code == 400, "unknown _method")
    check(client.get("/p/media/%2e%2e/auth/me").status_code in (400, 404) and client.get("/p/media/a/../../health").status_code in (400, 404), "no dot segments")
    check(routes.clean_path("media", "a b/c?d") == "media/a%20b/c%3Fd", "segments are encoded")
    try:
        routes.clean_path("media", "x/../y")
        check(False, "dot segment accepted")
    except Exception as e:  # noqa: BLE001
        check(getattr(e, "status_code", 0) == 400, "dot segment is a 400")
    check(client.get("/p/likes").status_code == 404 and client.post("/p/auth/login", json={}).status_code == 404, "only the four areas are relayed")
    os.environ["XGALLERY_UPLOAD_MAX_MB"] = "1"
    check(client.post("/p/media", content=b"x" * (1024 * 1024 + 1)).status_code == 413, "over the upload limit")
    os.environ.pop("XGALLERY_UPLOAD_MAX_MB")
    check(routes.upload_max_bytes() == 256 * 1024 * 1024, "default upload limit")
    os.environ["XGALLERY_UPLOAD_MAX_MB"] = "9999"
    check(routes.upload_max_bytes() == 256 * 1024 * 1024, "the limit never passes the app's")
    os.environ.pop("XGALLERY_UPLOAD_MAX_MB")
    os.environ["XGALLERY_URL"] = "http://evil.example"
    check(client.get("/p/media").status_code == 503, "plain http to another machine is refused")
    os.environ["XGALLERY_URL"] = "http://xgallery:8000/"
    check(client.get("/p/posts/p1").status_code == 200 and fake.seen[-1].url == "http://xgallery:8000/api/posts/p1", "the container address is allowed")
    os.environ.pop("XGALLERY_URL")
    fake.down = True
    r = client.get("/p/media")
    check(r.status_code == 502 and TOKEN not in r.text, "a dead app is a 502")
    fake.down = False


def test_status() -> None:
    s = client.get("/p/status?fresh=true").json()
    check(s["up"] is True and s["owner"] is True and s["tokenSet"] is True and TOKEN not in json.dumps(s), "up, owner, no token in the answer")
    check(s["counts"]["media"] == {"n": 250, "more": False, "ok": True}, "media counted over pages")
    check(s["counts"]["albums"]["n"] == 4 and s["counts"]["posts"]["n"] == 9 and s["counts"]["comments"]["n"] == 31, "totals are used")
    n = len(fake.seen)
    client.get("/p/status")
    check(len(fake.seen) == n, "status is cached")
    client.post("/p/posts", json={"text": "x"})
    client.get("/p/status")
    check(len(fake.seen) > n + 1, "a write drops the cache")
    old, routes.COUNT_PAGES_MAX = routes.COUNT_PAGES_MAX, 2
    check(routes.count("media") == {"n": 200, "more": True, "ok": True}, "a long list is counted up to the cap")
    routes.COUNT_PAGES_MAX = old
    check(routes.count("nothing-here")["ok"] is False, "an unreadable list has no count")
    fake.owner_tokens = set()
    check(client.get("/p/status?fresh=true").json()["owner"] is False, "a refused token = visitor")
    check(routes.health_probe()["status"] == "warn", "refused token is a warning")
    fake.owner_tokens = {TOKEN}
    c = client.get("/p/config").json()
    check(c == {"url": "https://xgallery.amberxai.com", "urlOk": True, "tokenSet": True, "uploadMaxBytes": 256 * 1024 * 1024, "restartReady": False}, "config, no secrets")


def test_health() -> None:
    check(routes.health_probe() == {"status": "ok", "summary": "X Gallery is up.", "details": [], "link": "https://xgallery.amberxai.com"}, "ok")
    os.environ.pop("XGALLERY_SERVICE_TOKEN")
    p = routes.health_probe()
    check(p["status"] == "warn" and "no owner service token" in p["summary"], "no token is a warning")
    os.environ["XGALLERY_SERVICE_TOKEN"] = TOKEN
    fake.health = {**fake.health, "data": False}
    p = routes.health_probe()
    check(p["status"] == "error" and "missing its data store" in p["summary"], "running without its data store")
    fake.health = {**fake.health, "data": True}
    fake.down = True
    p = routes.health_probe()
    check(p["status"] == "error" and p["unreachable"] is True and p["summary"].startswith("X Gallery is down"), "down, in plain words")
    s = client.get("/p/status?fresh=true").json()
    check(s["up"] is False and s["counts"] == {} and s["owner"] is None, "a down app has no counts")

    check(routes.restart()["state"] == "failed" and "XGALLERY_COOLIFY_UUID" in routes.restart()["message"], "restart needs the app id")
    os.environ.update({"XGALLERY_COOLIFY_UUID": "abc123", "COOLIFY_URL": "http://coolify.example", "COOLIFY_TOKEN": "cool-secret-token"})
    check(routes.restart()["state"] == "failed" and fake.restarts == 0, "the Coolify token is not sent over plain http")
    os.environ["COOLIFY_URL"] = "http://coolify:8080"
    check(client.post("/p/restart", json={}).status_code == 400 and fake.restarts == 0, "restart needs confirm")
    r = client.post("/p/restart", json={"confirm": True})
    check(r.status_code == 200 and r.json()["state"] == "started" and fake.restarts == 1, "restart through Coolify")
    last = fake.seen[-1]
    check(last.method == "POST" and last.url == "http://coolify:8080/api/v1/applications/abc123/restart" and last.headers["Authorization"] == "Bearer cool-secret-token", "the Coolify call")
    fake.coolify_status = 403
    r = client.post("/p/restart", json={"confirm": True})
    check(r.status_code == 503 and "refused" in r.json()["detail"] and "cool-secret-token" not in r.text, "a refused restart says so")
    fake.coolify_status = 200

    class Registry:
        def __init__(self) -> None:
            self.specs: list[tuple[dict, str]] = []

        def register(self, spec: dict, owner: str = "") -> str:
            self.specs.append((spec, owner))
            return spec["id"]

    reg = Registry()
    check(routes.ensure_health() is False, "no systems check yet: not registered")
    plugin_services.provide(routes.HEALTH, reg, "test")
    check(routes.ensure_health() is True and routes.ensure_health() is True and len(reg.specs) == 1, "registered once")
    spec_, owner = reg.specs[0]
    check(spec_["id"] == "xgallery.up" and owner == "xgallery" and spec_["breaks"] and spec_["run"]()["status"] == "error", "the check")
    n = fake.restarts
    check(spec_["autoFix"]["label"] == "Restart X Gallery" and spec_["autoFix"]["run"]()["state"] == "started" and fake.restarts == n + 1, "its auto-fix restarts the app")
    fake.down = False


for t in (test_relay, test_status, test_health):
    t()
print(f"xgallery plugin: {passed} checks passed")
