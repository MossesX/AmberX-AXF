"""The Apps page's server part. Mounted at /api/plugins/<this folder>/ (console token or a signed-in wall admin).

The console already files CI's app bundle (app-catalog@1, server/app_catalog.py: ``catalog.json`` + the APKs, checked
against their sha256) in the shared catalog folder. This plugin reads that folder and hands the files out itself, so
the page and its downloads need nothing from the hub's web UI:

  GET  /catalog                      every app, newest build first, each with its latest and earlier builds
  POST /ticket   {project, file}     a short-lived download address for one build of one app
  GET  /device/download/<ticket>/<file>.apk    the APK itself (a device route: the ticket is the check)

Why a ticket: the old Download button sent the phone to the hub's own download path, which answered with the hub's
sign-in page whenever the phone's browser held no hub session there, so nothing was downloaded. A download is a plain
navigation handed to Android's downloader, which sends neither the console token nor always the browser's cookies. The
ticket address needs neither: it is made for a caller the console already let in, names exactly one file from the
catalog, and stops working after a few minutes. Nothing is written anywhere; tickets live in memory only.
"""
from __future__ import annotations

import json
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

import app_catalog

FOLDER = Path(__file__).resolve().parents[1].name
APK_MEDIA = "application/vnd.android.package-archive"
PROJECT_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
FILE_RE = re.compile(r"^[a-z0-9][A-Za-z0-9.+_-]{0,120}\.apk$")
TICKET_RE = re.compile(r"^[A-Za-z0-9_-]{20,64}$")
TICKET_S = 600          # long enough for a slow phone download to resume, short enough to be useless when shared
TICKETS_MAX = 200
APPS_MAX = 200
BUILDS_MAX = 20
NO_STORE = {"cache-control": "no-store"}

router = APIRouter()
device_router = APIRouter()

_tickets: dict[str, tuple[float, str, str]] = {}  # ticket -> (expires, project, file name)
_lock = threading.Lock()


# ---------------------------------------------------------------- the catalog

def catalog_dir() -> Path | None:
    """The shared catalog folder the console files CI's bundle in (None when this console keeps no catalog)."""
    return app_catalog.default_dir()


def _raw() -> dict[str, Any]:
    folder = catalog_dir()
    if not folder:
        return {}
    try:
        cat = json.loads((folder / "catalog.json").read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return cat if isinstance(cat, dict) else {}


def _build(project: str, raw: Any) -> dict[str, Any] | None:
    """One build row, or None when anything about it is off (name, size, a file outside its project's folder)."""
    if not isinstance(raw, dict):
        return None
    path = raw.get("file")
    version = raw.get("version")
    if not isinstance(path, str) or not isinstance(version, str) or not version or len(version) > 64:
        return None
    name = path.rsplit("/", 1)[-1]
    if path != f"apks/{project}/{name}" or not FILE_RE.match(name):
        return None
    size = raw.get("size")
    n = raw.get("build")
    return {
        "version": version,
        "build": n if isinstance(n, int) and not isinstance(n, bool) and n >= 0 else None,
        "file": name,
        "size": size if isinstance(size, int) and not isinstance(size, bool) and size >= 0 else None,
        "sha256": raw["sha256"] if isinstance(raw.get("sha256"), str) and re.fullmatch(r"[0-9a-f]{64}", raw["sha256"]) else "",
        "builtAt": raw["builtAt"] if isinstance(raw.get("builtAt"), str) and len(raw["builtAt"]) <= 64 else None,
        "commit": raw["commit"] if isinstance(raw.get("commit"), str) and re.fullmatch(r"[0-9a-f]{7,40}", raw["commit"]) else "",
    }


def _newest_first(b: dict[str, Any]) -> tuple[str, int]:
    return (b.get("builtAt") or "", b.get("build") or 0)


def read_catalog() -> dict[str, Any]:
    """Every app with a usable build, the app built last first; each app's builds newest first."""
    cat = _raw()
    apps: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in cat.get("apps") if isinstance(cat.get("apps"), list) else []:
        if len(apps) >= APPS_MAX or not isinstance(entry, dict):
            continue
        project = entry.get("project")
        if not isinstance(project, str) or not PROJECT_RE.match(project) or project in seen:
            continue
        builds: list[dict[str, Any]] = []
        files: set[str] = set()
        rows = entry.get("versions") if isinstance(entry.get("versions"), list) else []
        for raw in [entry.get("latest"), *rows]:
            b = _build(project, raw)
            if b and b["file"] not in files:
                files.add(b["file"])
                builds.append(b)
        if not builds:
            continue
        builds.sort(key=_newest_first, reverse=True)
        seen.add(project)
        name = entry.get("name")
        apps.append({
            "project": project,
            "name": name if isinstance(name, str) and 0 < len(name) <= 80 else project,
            "platform": entry["platform"] if isinstance(entry.get("platform"), str) and len(entry["platform"]) <= 20 else "android",
            "appId": entry["appId"] if isinstance(entry.get("appId"), str) and len(entry["appId"]) <= 200 else "",
            "latest": builds[0],
            "earlier": builds[1:BUILDS_MAX],
        })
    apps.sort(key=lambda a: _newest_first(a["latest"]), reverse=True)
    updated = cat.get("updatedAt")
    return {"ok": True, "enabled": catalog_dir() is not None, "updatedAt": updated if isinstance(updated, str) else None, "apps": apps}


def apk_path(project: str, name: str) -> Path | None:
    """The file of one build, only if the catalog lists it and it is really inside the catalog's own folder."""
    folder = catalog_dir()
    if not folder or not PROJECT_RE.match(project or "") or not FILE_RE.match(name or ""):
        return None
    listed = any(a["project"] == project and any(b["file"] == name for b in [a["latest"], *a["earlier"]]) for a in read_catalog()["apps"])
    if not listed:
        return None
    root = (folder / "apks").resolve()
    p = (root / project / name).resolve()
    return p if p.is_file() and root in p.parents else None


# ---------------------------------------------------------------- routes (console token or wall admin)

@router.get("/catalog")
def catalog() -> JSONResponse:
    return JSONResponse(read_catalog(), headers=NO_STORE)


@router.post("/ticket")
async def ticket(request: Request) -> JSONResponse:
    """A download address for one build: ``{project, file?}`` (no file = the app's latest build)."""
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "send {project, file?}")
    project = str(body.get("project") or "")
    name = str(body.get("file") or "")
    app = next((a for a in read_catalog()["apps"] if a["project"] == project), None)
    if not app:
        raise HTTPException(404, "no such app in the catalog")
    name = name or app["latest"]["file"]
    if not apk_path(project, name):
        raise HTTPException(404, "that build is not in the catalog (it may have been replaced by a newer one: refresh)")
    now = time.time()
    t = secrets.token_urlsafe(24)
    with _lock:
        for k in [k for k, v in _tickets.items() if v[0] < now]:
            _tickets.pop(k, None)
        if len(_tickets) >= TICKETS_MAX:
            raise HTTPException(429, "too many downloads waiting; try again in a few minutes")
        _tickets[t] = (now + TICKET_S, project, name)
    return JSONResponse({"ok": True, "project": project, "file": name, "expiresIn": TICKET_S,
                         "url": f"/api/plugins/{FOLDER}/device/download/{t}/{name}"}, headers=NO_STORE)


# ---------------------------------------------------------------- device routes (no console token: the ticket is the check)

def _wire(code: str, message: str, status: int) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status, headers={**NO_STORE, "pragma": "no-cache"})


@device_router.post("/hello")
async def device_hello() -> JSONResponse:
    """The paired-device hello every plugin with device routes answers. No device pairs with this plugin (its one
    device route checks a download ticket), so a device token is refused with a wire error, never the wall's bare 401."""
    return _wire("denied", "no device pairs with this plugin: its downloads check a ticket", 403)


@device_router.get("/download/{t}/{name}")
def download(t: str, name: str) -> Any:
    """The APK a ticket was made for, as a file download Android's installer opens."""
    with _lock:
        v = _tickets.get(t) if TICKET_RE.match(t or "") else None
        if v and v[0] < time.time():
            _tickets.pop(t, None)
            v = None
    if not v or not secrets.compare_digest(v[2], name):
        return _wire("denied", "this download link has ended; press Download on the console's Apps page again", 403)
    p = apk_path(v[1], v[2])
    if not p:
        return _wire("not_found", "that build is no longer in the catalog", 404)
    return FileResponse(p, media_type=APK_MEDIA, filename=v[2], headers={**NO_STORE, "x-content-type-options": "nosniff"})
