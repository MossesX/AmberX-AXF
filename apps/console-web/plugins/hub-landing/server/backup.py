"""Nightly backups of James's hub, restorable from Brett's console (Brett, Dec 20 2026: "no encryption"; replaces the
Dec 18 encrypted-backup idea).

Three parts, each with only what it needs:

1. The VPS (root, cron): ``install.mjs --james-backups`` installs ``/etc/cron.d/axhub-james-backup``, which runs
   ``install.mjs --james-backup-tick`` every minute. The tick takes the nightly backup (03:30 UTC, once a day), and
   carries out what Brett asked for from his console (back up now, restore one). A backup is a plain ``.tar.gz`` of
   James's three volumes (his hub's data and projects, his pages' data), not encrypted, in ``/var/backups/axhub-james``
   (``JAMES_BACKUP_DIR``), root only. A restore first backs up what is there now (``before-restore``), stops his two
   containers, puts the backup back and starts them again. Old ones are pruned (14 nightly, 5 manual, 5 before-restore).
2. The sidecar ``axhub-james-backup`` (this file run as ``python -I backup.py serve``, stdlib only): no Docker socket,
   no host folder but the backups (read-only) and their ``requests/`` folder. It lists the backups and the log, and
   drops a request file for the tick; it never runs a restore itself. Token: ``JAMES_BACKUP_TOKEN``.
3. Brett's console (``router`` below, mounted at /api/plugins/hub-landing/, console token):

     GET  james/backups           connected or not, the backups (newest first), what is queued, the last log lines
     POST james/backups/run       back up now (the tick takes it within a minute)
     POST james/backups/restore   { name, confirm: name } → restore that backup (the tick takes it within a minute)

   Config on Brett's console only: AXF_JAMES_BACKUP_TOKEN (or a JAMES_BACKUP_TOKEN line in AXF_JAMES_BACKUP_TOKEN_FILE,
   else in AXF_JAMES_WEB_TOKEN_FILE), AXF_JAMES_BACKUP_URL (default http://axhub-james-backup:7091). James's own
   container has none of these, so there it says "not set up". The token never leaves the server.

Backup names are ``james-<YYYYMMDD>-<HHMMSS>-<nightly|manual|before-restore>.tar.gz`` (UTC); install.mjs makes the same.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

NAME = re.compile(r"^james-(\d{8})-(\d{6})-(nightly|manual|before-restore)\.tar\.gz$")
KINDS = ("nightly", "manual", "before-restore")
REQ_BACKUP = "request-backup"
REQ_RESTORE = "request-restore"
LOG = "backup.log"
LOG_LINES = 30
PORT = 7091
NIGHTLY = "03:30 UTC"
KEEP = {"nightly": 14, "manual": 5, "before-restore": 5}


# ── shared: reading the backups folder (the sidecar's view of it) ─────────────────────────────────────────────────

def parse(name: str) -> dict[str, Any] | None:
    m = NAME.match(name)
    if not m:
        return None
    d, t, kind = m.groups()
    return {"name": name, "kind": kind, "at": f"{d[:4]}-{d[4:6]}-{d[6:]}T{t[:2]}:{t[2:4]}:{t[4:]}Z"}


def list_backups(folder: Path) -> list[dict[str, Any]]:
    rows = []
    try:
        entries = list(folder.iterdir())
    except OSError:
        return []
    for p in entries:
        b = parse(p.name)
        if b and p.is_file():
            try:
                b["size"] = p.stat().st_size
            except OSError:
                continue
            rows.append(b)
    rows.sort(key=lambda r: r["at"], reverse=True)
    return rows


def log_tail(folder: Path, n: int = LOG_LINES) -> list[str]:
    try:
        lines = (folder / LOG).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    return [ln for ln in lines if ln.strip()][-n:][::-1]


def pending(requests: Path) -> dict[str, Any]:
    restore = ""
    try:
        restore = (requests / REQ_RESTORE).read_text(encoding="utf-8").strip()
    except OSError:
        pass
    return {"backup": (requests / REQ_BACKUP).exists(), "restore": restore or None}


def overview(folder: Path) -> dict[str, Any]:
    return {"backups": list_backups(folder), "pending": pending(folder / "requests"), "log": log_tail(folder),
            "nightly": NIGHTLY, "keep": KEEP, "encrypted": False}


class RequestError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def ask_backup(folder: Path) -> dict[str, Any]:
    req = folder / "requests"
    (req / REQ_BACKUP).write_text("manual\n", encoding="utf-8")
    return {"queued": "backup", **overview(folder)}


def ask_restore(folder: Path, name: str) -> dict[str, Any]:
    if not parse(name or ""):
        raise RequestError(400, "That isn't a backup name.")
    if not (folder / name).is_file():
        raise RequestError(404, f"No backup {name} on the VPS.")
    req = folder / "requests"
    if pending(req)["restore"]:
        raise RequestError(409, "A restore is already waiting; it runs within a minute.")
    (req / REQ_RESTORE).write_text(name + "\n", encoding="utf-8")
    return {"queued": "restore", "name": name, **overview(folder)}


# ── the sidecar (python -I backup.py serve): stdlib only ──────────────────────────────────────────────────────────

def make_server(folder: Path, token: str, host: str = "0.0.0.0", port: int = PORT):  # noqa: S104 (inside its network)
    import http.server

    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = "axhub-james-backup"

        def log_message(self, *a: Any) -> None:  # no request log (the tick's log is the record)
            pass

        def _send(self, code: int, body: Any) -> None:
            raw = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _authed(self) -> bool:
            got = self.headers.get("authorization", "")
            return bool(token) and hmac.compare_digest(got.encode(), f"Bearer {token}".encode())

        def _body(self) -> dict[str, Any]:
            n = min(int(self.headers.get("content-length") or 0), 4096)
            try:
                b = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return {}
            return b if isinstance(b, dict) else {}

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?")[0]
            if path == "/healthz":
                return self._send(200, {"ok": True})
            if not self._authed():
                return self._send(401, {"detail": "backup token required"})
            if path == "/backups":
                return self._send(200, overview(folder))
            return self._send(404, {"detail": "no such route"})

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?")[0]
            if not self._authed():
                return self._send(401, {"detail": "backup token required"})
            try:
                if path == "/backups/run":
                    return self._send(202, ask_backup(folder))
                if path == "/restore":
                    return self._send(202, ask_restore(folder, str(self._body().get("name") or "")))
            except RequestError as e:
                return self._send(e.status, {"detail": e.message})
            except OSError as e:
                return self._send(500, {"detail": f"The request couldn't be written ({e.strerror or e})."})
            return self._send(404, {"detail": "no such route"})

    return http.server.ThreadingHTTPServer((host, port), Handler)


def serve() -> None:
    token = os.environ.get("JAMES_BACKUP_TOKEN", "").strip()
    if not token:
        raise SystemExit("JAMES_BACKUP_TOKEN is empty: install.mjs --james-backups makes it.")
    folder = Path(os.environ.get("JAMES_BACKUP_DIR") or "/backups")
    make_server(folder, token, port=int(os.environ.get("PORT") or PORT)).serve_forever()


# ── Brett's console (router) ──────────────────────────────────────────────────────────────────────────────────────

BACKUP_URL = "http://axhub-james-backup:7091"
TIMEOUT = 10.0
_URL = re.compile(r"^https?://[a-z0-9.-]+(:\d+)?$", re.I)
_TOKEN_LINE = re.compile(r"^\s*(?:export\s+)?JAMES_BACKUP_TOKEN\s*=\s*['\"]?([^'\"\s]+)", re.M)


def backup_token() -> str:
    tok = os.environ.get("AXF_JAMES_BACKUP_TOKEN", "").strip()
    if tok:
        return tok
    for var in ("AXF_JAMES_BACKUP_TOKEN_FILE", "AXF_JAMES_WEB_TOKEN_FILE"):
        f = os.environ.get(var, "").strip()
        if not f:
            continue
        try:
            m = _TOKEN_LINE.search(Path(f).read_text(encoding="utf-8"))
        except OSError:
            continue
        if m:
            return m.group(1)
    return ""


def _base() -> str:
    v = (os.environ.get("AXF_JAMES_BACKUP_URL") or BACKUP_URL).strip().rstrip("/")
    if not _URL.match(v):
        raise RequestError(500, f"AXF_JAMES_BACKUP_URL must be an address like {BACKUP_URL}.")
    return v


def call(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    tok = backup_token()
    if not tok:
        raise RequestError(503, "James's backups aren't set up on this console: run install.mjs --james-backups on the VPS and set AXF_JAMES_BACKUP_TOKEN.")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(_base() + path, data=data, method=method)
    req.add_header("Accept", "application/json")
    req.add_header("Authorization", f"Bearer {tok}")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:  # noqa: S310 (fixed http(s) origin, checked above)
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read() or b"{}").get("detail")
        except (ValueError, AttributeError):
            detail = None
        if e.code == 401:
            detail = "The backup sidecar refused this console's token: AXF_JAMES_BACKUP_TOKEN doesn't match its JAMES_BACKUP_TOKEN."
        raise RequestError(e.code, detail or f"The backup sidecar answered {e.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise RequestError(502, f"James's backups didn't answer ({reason}). Is axhub-james-backup running? (install.mjs --james-backups)") from None


def status() -> dict[str, Any]:
    if not backup_token():
        return {"configured": False, "reachable": False, "encrypted": False,
                "error": "Not set up: run install.mjs --james-backups on the VPS, then set AXF_JAMES_BACKUP_TOKEN on this console."}
    try:
        return {"configured": True, "reachable": True, **call("GET", "/backups")}
    except RequestError as e:
        return {"configured": True, "reachable": e.status not in (502, 504), "encrypted": False, "error": e.message}


try:  # the sidecar runs this file with the standard library only
    from fastapi import APIRouter, HTTPException
    from pydantic import BaseModel
    from starlette.concurrency import run_in_threadpool
except ImportError:  # pragma: no cover - sidecar
    APIRouter = None  # type: ignore[assignment,misc]

if APIRouter is not None:
    router = APIRouter()

    async def _run(fn: Any, *args: Any) -> Any:
        try:
            return await run_in_threadpool(fn, *args)
        except RequestError as e:
            raise HTTPException(e.status, e.message) from None

    class RestoreIn(BaseModel):
        name: str = ""
        confirm: str = ""

    def _restore(name: str, confirm: str) -> Any:
        if not parse(name):
            raise RequestError(400, "Say which backup to restore (its name).")
        if confirm != name:
            raise RequestError(428, "Restoring replaces what James's hub holds now: send confirm = the backup's name.")
        return call("POST", "/restore", {"name": name})

    @router.get("/james/backups")
    async def get_backups() -> dict[str, Any]:
        return await _run(status)

    @router.post("/james/backups/run")
    async def post_backup_now() -> Any:
        return await _run(call, "POST", "/backups/run", {})

    @router.post("/james/backups/restore")
    async def post_restore(body: RestoreIn) -> Any:
        return await _run(_restore, body.name, body.confirm)


if __name__ == "__main__" and sys.argv[1:2] == ["serve"]:
    serve()
