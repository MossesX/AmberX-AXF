#!/usr/bin/env python3
"""Self-test for the Text Threads plugin's server part, with the Text Threads service mocked.

    python3 apps/console-web/plugins/text-threads/server/test.py

A small HTTP server on 127.0.0.1 stands in for the service: it records every request and answers from a script. The
plugin's router is loaded the way the console loads it and called through FastAPI's test client on a temporary data
folder.

  settings   defaults, the env address, saving, bad values refused, the token never returned or stored
  relay      every route calls the right service path with the bearer token and returns the service's JSON
  guards     ids that are not numbers, delete without confirm, a missing token
  errors     service 404 / 422 keep their detail; 401, a sign-in redirect, 500, non-JSON and a dead address are 502
  health     the entry loads without health.py, loads one that is there, and survives a broken one
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import sys
import tempfile
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SERVER = Path(__file__).resolve().parent
TMP = Path(tempfile.mkdtemp(prefix="axf-text-threads-test-"))
TOKEN = "service-token-for-the-test-0123456789"
os.environ["AXF_PLUGINS_DATA_DIR"] = str(TMP / "plugins")
for k in [k for k in os.environ if k.startswith(("AXF_TEXT_THREADS_", "TT_"))]:
    os.environ.pop(k)
os.environ["AXF_TEXT_THREADS_TOKEN"] = TOKEN

# ── the mocked service ────────────────────────────────────────────────────────────────────────────────────────────────
SEEN: list[dict] = []
SCRIPT: dict[str, tuple[int, object, dict]] = {}  # "METHOD /path" -> (status, body, headers)


class Service(BaseHTTPRequestHandler):
    def _any(self) -> None:
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n) if n else b""
        path, _, query = self.path.partition("?")
        SEEN.append({"method": self.command, "path": path, "query": query, "auth": self.headers.get("authorization"),
                     "body": json.loads(raw) if raw else None})
        status, body, headers = SCRIPT.get(f"{self.command} {path}", (404, {"detail": "not scripted"}, {}))
        out = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json" if not isinstance(body, bytes) else "text/html")
        self.send_header("content-length", str(len(out)))
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = _any

    def log_message(self, *a: object) -> None:
        pass


httpd = ThreadingHTTPServer(("127.0.0.1", 0), Service)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{httpd.server_address[1]}"


def script(route: str, body: object, status: int = 200, **headers: str) -> None:
    SCRIPT[route] = (status, body, headers)


# the console's data layer (server/data_store.py), on the path as it is inside the console server
sys.path.insert(0, str(SERVER.parents[2] / "server"))

# ── the plugin, loaded like the console loads it ──────────────────────────────────────────────────────────────────────
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []


def load(name: str, folder: Path = SERVER):
    full = f"axf_console_plugins.{name}"
    spec = importlib.util.spec_from_file_location(full, folder / "__init__.py", submodule_search_locations=[str(folder)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[full] = mod
    spec.loader.exec_module(mod)
    return mod


os.environ["AXF_TEXT_THREADS_NO_HEALTH"] = "1"
mod = load("text_threads_test")
os.environ.pop("AXF_TEXT_THREADS_NO_HEALTH")
R = sys.modules["axf_console_plugins.text_threads_test.routes"]
R.TIMEOUT_S = 5.0

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)

PASSED = 0


def ok(cond: object, what: str) -> None:
    global PASSED
    if not cond:
        raise AssertionError(what)
    PASSED += 1


def last() -> dict:
    return SEEN[-1]


def settings() -> None:
    s = c.get("/p/settings").json()
    ok(s["serviceUrl"] == "https://johnny.amberxai.com" and s["tokenEnv"] == "AXF_TEXT_THREADS_TOKEN", "the defaults")
    ok(s["tokenSet"] is True and TOKEN not in json.dumps(s), "tokenSet says so, the token is never returned")
    os.environ["AXF_TEXT_THREADS_URL"] = "http://text-threads:8000/"
    ok(c.get("/p/settings").json()["serviceUrl"] == "http://text-threads:8000", "the env address is the default when nothing is saved")
    os.environ.pop("AXF_TEXT_THREADS_URL")
    for bad in ("ftp://x", "johnny.amberxai.com", "https://u:p@x.example", "https://x.example/?a=1", "https://" + "a" * 400):
        ok(c.put("/p/settings", json={"serviceUrl": bad}).status_code == 422, f"refuses the address {bad[:30]}")
    for bad in ("GITHUB_TOKEN", "AXF_TOKEN", "tt_lower", "TT_", "AXF_TEXT_THREADS_x"):
        ok(c.put("/p/settings", json={"tokenEnv": bad}).status_code == 422, f"refuses the variable name {bad}")
    ok(not R.settings_file().exists(), "a refused change saves nothing")
    r = c.put("/p/settings", json={"serviceUrl": BASE + "/", "tokenEnv": "TT_ADMIN_TOKEN"})
    ok(r.status_code == 200 and r.json()["serviceUrl"] == BASE and r.json()["tokenEnv"] == "TT_ADMIN_TOKEN", "saves both")
    ok(r.json()["tokenSet"] is False, "the newly named variable is not set")
    saved = R.settings_file().read_text()
    ok(TOKEN not in saved and (R.settings_file().stat().st_mode & 0o777) == 0o600, "the file holds no token and is 0600")
    ok(R.settings_file().parent == TMP / "plugins" / "text-threads", "settings live in the plugin's data folder")
    r = c.put("/p/settings", json={"tokenEnv": ""})
    ok(r.json()["tokenEnv"] == "AXF_TEXT_THREADS_TOKEN" and r.json()["serviceUrl"] == BASE, "an empty value puts the default back, the rest stays")
    R.settings_file().write_text("{broken")
    ok(c.get("/p/settings").json()["serviceUrl"] == "https://johnny.amberxai.com", "a broken file reads as the defaults")
    R.settings_file().write_text(json.dumps({"serviceUrl": BASE, "tokenEnv": "GITHUB_TOKEN"}))
    ok(c.get("/p/settings").json()["tokenEnv"] == "AXF_TEXT_THREADS_TOKEN", "a hand-edited variable name outside the allowed ones is ignored")
    c.put("/p/settings", json={"serviceUrl": BASE})


def relay() -> None:
    threads = [{"id": 7, "name": "Mom", "numbers": ["+15550001"], "isGroup": False, "messageCount": 3, "firstAt": 1, "lastAt": 2, "mediaBytes": 0, "share": None}]
    script("GET /api/threads", threads)
    r = c.get("/p/threads")
    ok(r.status_code == 200 and r.json() == threads, "threads: the service's JSON, unchanged")
    ok(last()["auth"] == f"Bearer {TOKEN}", "the service token goes out as a bearer")

    page = {"messages": [{"id": 1, "body": "hi \U0001f600"}], "hasMoreBefore": True, "hasMoreAfter": False}
    script("GET /api/threads/7/messages", page)
    r = c.get("/p/threads/7/messages", params={"before": 90, "limit": 50})
    ok(r.json() == page and last()["path"] == "/api/threads/7/messages", "messages")
    ok(sorted(last()["query"].split("&")) == ["before=90", "limit=50"], "only the paging fields that were given are sent")
    c.get("/p/threads/7/messages")
    ok(last()["query"] == "", "no paging fields: none sent")

    script("PATCH /api/threads/7", {**threads[0], "name": "Mother"})
    r = c.patch("/p/threads/7", json={"name": "Mother", "other": 1})
    ok(r.json()["name"] == "Mother" and last()["body"] == {"name": "Mother"}, "rename sends only the name")
    c.patch("/p/threads/7", json={})
    ok(last()["body"] == {"name": ""}, "no name = clear the custom name")
    ok(c.patch("/p/threads/7", json={"name": 5}).status_code == 422, "a name that is not text is refused here")

    script("DELETE /api/threads/7", {"ok": True, "id": 7, "files": {"removed": 2, "missing": 0, "refused": 0}})
    n = len(SEEN)
    r = c.delete("/p/threads/7")
    ok(r.status_code == 400 and "confirm" in r.json()["detail"] and len(SEEN) == n, "delete without confirm never reaches the service")
    r = c.delete("/p/threads/7", params={"confirm": "true"})
    ok(r.status_code == 200 and r.json()["files"]["removed"] == 2 and last()["method"] == "DELETE", "delete with confirm")

    made = {"id": 3, "threadId": 7, "token": "t" * 43, "url": "https://johnny.amberxai.com/s/" + "t" * 43, "expiresAt": None, "hasPasscode": True}
    script("POST /api/threads/7/shares", made, 201)
    r = c.post("/p/threads/7/shares", json={"passcode": "1234", "expiresAt": "", "junk": True})
    ok(r.status_code == 201 and r.json() == made, "create share: 201 and the link, as the service gave it")
    ok(last()["body"] == {"passcode": "1234"}, "only expiry and passcode are sent, empty ones left out")
    r = c.post("/p/threads/7/shares")
    ok(r.status_code == 201 and last()["body"] == {}, "create share with no body")

    shares = [{"id": 3, "threadId": 7, "threadName": "Mom", "state": "live", "hasPasscode": True}]
    script("GET /api/shares", shares)
    ok(c.get("/p/shares").json() == shares, "shares")
    script("DELETE /api/shares/3", {"ok": True, "id": 3})
    ok(c.delete("/p/shares/3").json() == {"ok": True, "id": 3} and last()["path"] == "/api/shares/3", "revoke")

    imports = [{"id": 1, "filename": "sms.xml", "status": "done", "smsCount": 10, "mmsCount": 4}]
    script("GET /api/imports", imports)
    ok(c.get("/p/imports").json() == imports, "imports")
    report = {**imports[0], "threads": [], "totals": {"messages": 14, "claimed": 15, "missing": 1}, "missing": 1}
    script("GET /api/imports/1", report)
    ok(c.get("/p/imports/1").json() == report, "import report")


def guards() -> None:
    n = len(SEEN)
    for path in ("/p/threads/abc/messages", "/p/threads/7x/messages", "/p/imports/..", "/p/imports/-1", "/p/threads/" + "9" * 30 + "/messages"):
        ok(c.get(path).status_code == 404, f"{path[:28]} is not found")
    ok(c.delete("/p/shares/x").status_code == 404 and c.patch("/p/threads/x", json={"name": "a"}).status_code == 404, "ids must be numbers")
    ok(c.delete("/p/threads/x", params={"confirm": "true"}).status_code == 404, "a bad id is not found before the confirm question")
    ok(len(SEEN) == n, "none of those reached the service")
    token = os.environ.pop("AXF_TEXT_THREADS_TOKEN")
    r = c.get("/p/threads")
    ok(r.status_code == 503 and "AXF_TEXT_THREADS_TOKEN" in r.json()["detail"] and len(SEEN) == n, "no token: 503 naming the variable, nothing sent")
    os.environ["AXF_TEXT_THREADS_TOKEN"] = token


def errors() -> None:
    script("GET /api/imports/99", {"detail": "no such import"}, 404)
    r = c.get("/p/imports/99")
    ok(r.status_code == 404 and r.json()["detail"] == "no such import", "the service's 404 and its words")
    script("PATCH /api/threads/7", {"detail": "name is longer than 200 characters"}, 422)
    r = c.patch("/p/threads/7", json={"name": "x" * 300})
    ok(r.status_code == 422 and "200" in r.json()["detail"], "the service's 422 and its words")
    script("POST /api/threads/7/shares", {"detail": "expiresAt is in the past"}, 400)
    ok(c.post("/p/threads/7/shares", json={"expiresAt": "2000-01-01"}).json()["detail"] == "expiresAt is in the past", "the service's 400")
    script("GET /api/threads", {"detail": "sign in at axHub first"}, 401)
    r = c.get("/p/threads")
    ok(r.status_code == 502 and "TT_ADMIN_TOKEN" in r.json()["detail"] and TOKEN not in r.text, "a refused token is 502, never the console's 401")
    script("GET /api/threads", b"", 302, location=f"{BASE}/auth/login")
    n = len(SEEN)
    r = c.get("/p/threads")
    ok(r.status_code == 502 and len(SEEN) == n + 1, "a redirect to the sign-in page is reported, not followed")
    script("GET /api/threads", {"detail": "database is down"}, 500)
    r = c.get("/p/threads")
    ok(r.status_code == 502 and "database is down" in r.json()["detail"], "a service 500 is 502 with its words")
    script("GET /api/threads", b"<html>sign in</html>")
    ok(c.get("/p/threads").status_code == 502, "an answer that is not JSON is 502")
    script("GET /api/threads", [])
    c.put("/p/settings", json={"serviceUrl": "http://127.0.0.1:9"})
    r = c.get("/p/threads")
    ok(r.status_code == 502 and "can't be reached" in r.json()["detail"], "a dead address is 502")
    c.put("/p/settings", json={"serviceUrl": BASE})
    ok(c.get("/p/threads").json() == [], "and works again once the address is right")


def health() -> None:
    ok(mod.health is None, "AXF_TEXT_THREADS_NO_HEALTH=1: health.py is left alone")
    copy = TMP / "copy" / "server"
    copy.mkdir(parents=True)
    for f in ("__init__.py", "routes.py"):
        shutil.copy(SERVER / f, copy / f)
    m = load("text_threads_none", copy)
    ok(m.health is None and m.router is not None, "no health.py: the routes load")
    (copy / "health.py").write_text("CALLS = []\n\ndef register_later():\n    CALLS.append(1)\n")
    m = load("text_threads_with", copy)
    ok(m.health is not None and m.health.CALLS == [1], "health.py is loaded and asked to register")
    (copy / "health.py").write_text("raise RuntimeError('boom')\n")
    err, sys.stderr = sys.stderr, open(os.devnull, "w")
    try:
        m = load("text_threads_broken", copy)
    finally:
        sys.stderr.close()
        sys.stderr = err
    ok(m.health is None and m.router is not None, "a broken health.py never stops the routes")


def manifest() -> None:
    """Every route is declared in plugin.json with a plain description, and nothing declared is gone."""
    m = json.loads((SERVER.parent / "plugin.json").read_text("utf-8"))
    declared = {i["route"]: i for i in m["commands"]["items"]}
    mounted = {f"{meth} {r.path}" for r in mod.router.routes for meth in r.methods if meth != "HEAD"}
    ok(set(declared) == mounted, f"plugin.json commands match the routes: {sorted(set(declared) ^ mounted)}")
    ok(all(len(i.get("description", "")) > 30 and i.get("id") and i.get("title") for i in declared.values()), "each has an id, a title and a description")
    ok(declared["DELETE /threads/{thread_id}"].get("destructive") and declared["DELETE /threads/{thread_id}"].get("confirm"), "delete is destructive and needs a confirm")
    ok(m["lifecycle"]["dataDir"] == ".axf-console/plugins/text-threads" and m["opens"] == "main", "data folder and opens")


try:
    for part in (settings, relay, guards, errors, health, manifest):
        part()
    print(f"text-threads server: {PASSED} checks passed")
finally:
    httpd.shutdown()
    shutil.rmtree(TMP, ignore_errors=True)
