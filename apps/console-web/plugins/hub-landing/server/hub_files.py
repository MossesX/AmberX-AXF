"""James's Files, reached through the capability ``axf.hub-files@1`` (the Files plugin), never by its folder.

``F`` reads like the files module did (``F.store()``, ``F.FilesError``, ``F.clean_name``, ``F.iso``). While the Files
plugin is off or not installed, every use answers 503 with a sentence that says so, and turning Files on again brings
this plugin back with nothing else to do.

No encryption (Brett, Dec 20 2026): James's files, gallery and notes are stored as normal files on the VPS so Brett
can open them. There is no master password, recovery key or encryption at rest; if James forgets his password, Brett
resets it. Don't add an encryption layer here or in the Files plugin.

Brett's access from his own console (Brett, Dec 20 2026): ``james_router`` (mounted with the landing page at
/api/plugins/hub-landing/james/) lets Brett open James's hub, see his files and galleries and fix or update it at any
time, with no code from James. Brett's console calls James's pages container (axhub-james-web) straight over the proxy
network with that container's own console token, so neither James's password nor a sign-in code is ever needed, and
James's hub keeps running its own storage cap and disk use (read and set through it here, never copied):

  GET  james            connected or not, his hub's address, his storage (used, cap, warning level, free disk)
  GET  james/files      his files and the storage line (sort = newest | oldest | name | size …, as Files takes)
  GET  james/gallery    his albums (a PIN-locked album still shows only its name and lock)
  GET  james/landing    his landing page / desktop as saved
  PUT  james/landing    change part of it (only the keys sent)
  PUT  james/storage    { quotaBytes?, warnPercent? }: his storage cap and warning level

Config, on Brett's console only (James's own container has none of these, so there it answers "not connected"):
AXF_JAMES_WEB_TOKEN (or the AXF_TOKEN / JAMES_WEB_TOKEN line in the file AXF_JAMES_WEB_TOKEN_FILE) = James's
JAMES_WEB_TOKEN; AXF_JAMES_WEB_URL (default http://axhub-james-web:7090); AXF_JAMES_PUBLIC_URL (default
https://james.amberxai.com), where Brett signs in with his own admin login. Only the paths above are relayed; the token
never leaves the server and is never logged.

The admin login is walled off from James's files (Brett, Dec 20 2026: "Keep it walled"): a browser signed in only with
Brett's admin login (server/admin_auth.py, the front door's admin answer) and no hub session of its own reaches the
admin panel (access log, admin password, resetting James's password) and the page document, never James's files,
pictures, galleries, storage or backups. ``admin_wall`` refuses those routes for it (server/__init__.py puts it on
every route of the plugin); James's own sign-in and Brett's console token are unchanged.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

import plugin_services

from .admin_auth import is_admin, viewing
from .password_reset import COOKIE as HUB_COOKIE

CAPABILITY = "axf.hub-files@1"

# James's data under this plugin: his latest files and pictures on the page, and everything james/… (files, gallery,
# landing relay, storage, backups). The admin login alone never reaches these.
JAMES_DATA = re.compile(r"/(?:landing/(?:files|picture)|james)(?:/|$)")
WALLED = "The admin login opens only the admin panel. James's files and galleries aren't reachable from it."


def admin_only(request: Request) -> bool:
    """Signed in with Brett's admin login and no hub session of its own (James's or a hub account's). The caller the
    admin wall let in (server/login_guard.py, a wall *user*) is that login whatever cookies the browser carries: Brett's
    own hub sets its session cookie for every amberxai.com name, so one in the jar is no session on this hub. Not while
    it is viewing as James (server/admin_auth.py): that view reads what James sees, and every change in it is refused."""
    if not is_admin(request) or viewing(request):
        return False
    c = getattr(request.state, "axf_user", None)
    if c is not None and not getattr(c, "admin", False):
        return True
    return not request.cookies.get(HUB_COOKIE)


def admin_wall(request: Request) -> None:
    """A dependency on every route of the plugin: the admin path never reaches James's files or galleries."""
    if JAMES_DATA.search(request.url.path) and admin_only(request):
        raise HTTPException(403, WALLED)


class FilesOff(HTTPException):
    def __init__(self) -> None:
        super().__init__(503, "Files is turned off. Turn the Files plugin on in Settings → Plugins to use this.")


class _Files:
    def __getattr__(self, name: str) -> Any:
        impl = plugin_services.get(CAPABILITY)
        if impl is None:
            raise FilesOff()
        return getattr(impl, name)

    @property
    def on(self) -> bool:
        return plugin_services.get(CAPABILITY) is not None


F = _Files()


# ── Brett's access to James's hub (james_router) ──────────────────────────────────────────────────────────────────

james_router = APIRouter()

JAMES_WEB_URL = "http://axhub-james-web:7090"
JAMES_PUBLIC_URL = "https://james.amberxai.com"
TIMEOUT = 15.0
_URL = re.compile(r"^https?://[a-z0-9.-]+(:\d+)?$", re.I)
_TOKEN_LINE = re.compile(r"^\s*(?:export\s+)?(?:AXF_TOKEN|JAMES_WEB_TOKEN)\s*=\s*['\"]?([^'\"\s]+)", re.M)
# What Brett's console may reach on James's: (method, path under /api/plugins/). Nothing else is relayed.
RELAYED = {
    ("GET", "hub-files/files"), ("GET", "hub-files/files/storage"), ("GET", "hub-files/files/settings"),
    ("PUT", "hub-files/files/settings"), ("GET", "hub-gallery/gallery"), ("GET", "hub-landing/landing"),
    ("PUT", "hub-landing/landing"),
}


def _url(name: str, default: str) -> str:
    v = (os.environ.get(name) or default).strip().rstrip("/")
    if not _URL.match(v):
        raise HTTPException(500, f"{name} must be an address like {default}.")
    return v


def james_token() -> str:
    tok = os.environ.get("AXF_JAMES_WEB_TOKEN", "").strip()
    if tok:
        return tok
    f = os.environ.get("AXF_JAMES_WEB_TOKEN_FILE", "").strip()
    if f:
        try:
            m = _TOKEN_LINE.search(Path(f).read_text(encoding="utf-8"))
        except OSError:
            return ""
        return m.group(1) if m else ""
    return ""


def james_config() -> dict[str, Any]:
    return {"configured": bool(james_token()), "url": _url("AXF_JAMES_PUBLIC_URL", JAMES_PUBLIC_URL)}


def _relay(method: str, path: str, query: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> Any:
    """One call to James's pages container with its console token; its answer (or its refusal, status kept)."""
    if (method, path) not in RELAYED:
        raise HTTPException(400, f"{method} {path} isn't something Brett's console reaches on James's hub.")
    tok = james_token()
    if not tok:
        raise HTTPException(503, "James's hub isn't connected: set AXF_JAMES_WEB_TOKEN on this console (his JAMES_WEB_TOKEN).")
    url = f"{_url('AXF_JAMES_WEB_URL', JAMES_WEB_URL)}/api/plugins/{path}"
    if query:
        url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v not in (None, "")})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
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
            detail = "James's hub refused this console's token: AXF_JAMES_WEB_TOKEN doesn't match his JAMES_WEB_TOKEN."
        raise HTTPException(e.code, detail or f"James's hub answered {e.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise HTTPException(502, f"James's hub didn't answer ({reason}). Is axhub-james-web running?") from None


async def relay(method: str, path: str, query: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> Any:
    return await run_in_threadpool(_relay, method, path, query, body)


@james_router.get("/james")
async def james_status() -> dict[str, Any]:
    """Connected or not and, when it is, his storage: used, cap, warning level and free disk, as his Files counts it."""
    out = james_config()
    if not out["configured"]:
        return {**out, "reachable": False, "error": "Not connected: set AXF_JAMES_WEB_TOKEN on this console (his JAMES_WEB_TOKEN)."}
    try:
        return {**out, "reachable": True, "storage": await relay("GET", "hub-files/files/storage")}
    except HTTPException as e:
        return {**out, "reachable": e.status_code not in (502, 504), "error": str(e.detail)}


@james_router.get("/james/files")
async def james_files(sort: str = "newest", q: str = "") -> Any:
    return await relay("GET", "hub-files/files", {"sort": sort, "q": q})


@james_router.get("/james/gallery")
async def james_gallery(kind: str = "all") -> Any:
    return await relay("GET", "hub-gallery/gallery", {"kind": kind})


@james_router.get("/james/landing")
async def james_landing() -> Any:
    return await relay("GET", "hub-landing/landing")


@james_router.put("/james/landing")
async def james_landing_save(body: dict[str, Any]) -> Any:
    return await relay("PUT", "hub-landing/landing", body=body)


@james_router.put("/james/storage")
async def james_storage(body: dict[str, Any]) -> Any:
    patch = {k: body[k] for k in ("quotaBytes", "warnPercent") if k in body}
    if not patch:
        raise HTTPException(400, "Send quotaBytes (0 = no cap) and/or warnPercent.")
    settings = await relay("PUT", "hub-files/files/settings", body=patch)
    return {"settings": settings, "storage": await relay("GET", "hub-files/files/storage")}
