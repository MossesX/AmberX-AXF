"""No lockout on James's hub (Brett, Dec 20 2026): Brett keeps his own admin login, axHub and the console keep their
access, and Brett can reset James's password when he forgets it. Mounted with the landing page at
/api/plugins/hub-landing/landing/access.

  GET  landing/access                  who keeps access (the standing policy) and, for a hub admin, the accounts
  POST landing/access/reset-password   { username, password, confirm } → a temporary password for that account

This replaces the Dec 18 idea of locking the hub on James's first sign-in: there is no first-login lock, no deleting
Brett's or Claude's access and no encryption (server/hub_files.py). James's first sign-in only asks him to pick his
own password (axHub's temporary-password flow); nothing in this plugin removes, disables or demotes an account.

Accounts, hashes and sessions are axHub's, never this plugin's. The reset carries the browser's own hub session (the
`axhub_session` cookie) to the hub's admin API (POST /auth/api/users/<id> { action: "password" }), so only a hub admin
can use it and the hub enforces that itself. The new password is temporary: James picks his own at his next sign-in.
Admin accounts are never reset from here (their passwords stay on the hub's own Users page), so this page can't be
used to lock Brett out. Nothing here stores or logs a password.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

router = APIRouter()

COOKIE = "axhub_session"
TEMP_MIN = 8  # axHub's temporary-password minimum; the hub's own answer wins when it sends one
TIMEOUT = 10.0
_ORIGIN = re.compile(r"^https?://[a-z0-9.-]+(:\d+)?$", re.I)

# The standing policy (Brett, Dec 20 2026). Read-only: no route or setting changes it.
ACCESS: dict[str, Any] = {
    "$axf": "hub-access@1",
    "lockout": False,
    "firstLoginLock": False,
    "encryption": False,
    "keeps": [
        {"who": "brett", "what": "Brett's own admin login on this hub"},
        {"who": "axhub", "what": "axHub's access (the hub runs the sign-in wall and the accounts)"},
        {"who": "console", "what": "the Dev Console's access (its token and its tools)"},
    ],
    "resetBy": "a hub admin (Brett), here or on the hub's Users page",
    "note": "James's first sign-in only asks him to pick his own password; it never removes anyone else's access.",
}


class ResetError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def hub_origin(request: Request) -> str:
    env = os.environ.get("AXF_MCP_HUB_URL", "").strip().rstrip("/")
    if env:
        if not _ORIGIN.match(env):
            raise ResetError(500, "AXF_MCP_HUB_URL must be an origin like https://james.amberxai.com.")
        return env
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    origin = f"{proto}://{host}"
    if not _ORIGIN.match(origin):
        raise ResetError(500, "The hub's address isn't known: set AXF_MCP_HUB_URL.")
    return origin


def _hub(origin: str, method: str, path: str, cookie: str, body: dict[str, Any] | None = None, csrf: str = "") -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(origin + path, data=data, method=method)
    req.add_header("Accept", "application/json")
    req.add_header("Cookie", f"{COOKIE}={cookie}")
    if body is not None:
        req.add_header("Content-Type", "application/json")
        req.add_header("Origin", origin)  # the hub's JSON writes are only taken from its own origin
        req.add_header("X-Axhub-Csrf", csrf)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        raise ResetError(502, f"The hub didn't answer ({getattr(e, 'reason', e)}). Try again in a minute.") from None
    try:
        out = json.loads(raw or b"{}")
    except ValueError:
        out = {}
    return status, out if isinstance(out, dict) else {}


def _message(out: dict[str, Any], fallback: str) -> str:
    err = out.get("error")
    if isinstance(err, dict) and isinstance(err.get("message"), str) and err["message"]:
        return err["message"]
    return fallback


def _session(request: Request) -> tuple[str, str, dict[str, Any]]:
    """(hub origin, session cookie, the hub's session answer); 401 when this browser isn't signed in on the hub."""
    origin = hub_origin(request)
    cookies = hub_cookies(request)
    if not cookies:
        raise ResetError(401, f"Sign in on the hub first ({origin}/auth/login).")
    for cookie in cookies:
        status, s = _hub(origin, "GET", "/auth/api/session", cookie)
        if status == 200 and s.get("signedIn"):
            return origin, cookie, s
    raise ResetError(401, f"The hub session has ended. Sign in again at {origin}/auth/login.")


HUB_COOKIES_MAX = 4


def hub_cookies(request: Request) -> list[str]:
    """Every hub session cookie this browser sent, the one the framework reads first. A browser can send two: Brett's own
    hub sets its session cookie for every amberxai.com name, so beside this hub's own (host-only) cookie his browser also
    carries one this hub has never heard of, under the same name and in no fixed order. Reading just one of them signed
    a fresh sign-in straight out again (Dec 21 2026: james / password, then /auth/first went back to the sign-in page)."""
    first = request.cookies.get(COOKIE, "")
    out = [first] if first else []
    for part in (request.headers.get("cookie") or "").split(";"):
        name, sep, value = part.partition("=")
        value = value.strip()
        if sep and name.strip() == COOKIE and value and value not in out:
            out.append(value)
    return out[:HUB_COOKIES_MAX]


def _users(origin: str, cookie: str) -> dict[str, Any] | None:
    """The hub's users page (admins only); None when the signed-in account isn't an admin."""
    status, page = _hub(origin, "GET", "/auth/api/users", cookie)
    if status in (401, 403):
        return None
    if status != 200:
        raise ResetError(502, _message(page, "The hub didn't list its accounts."))
    return page


def access(request: Request) -> dict[str, Any]:
    out = {"access": ACCESS, "admin": False, "accounts": None}
    try:
        origin, cookie, _s = _session(request)
    except ResetError:
        return out  # the policy is the same for everyone; signed out = no account list
    page = _users(origin, cookie)
    if page is None:
        return out
    rows = [u for u in page.get("users", []) if isinstance(u, dict)]
    out["admin"] = True
    out["accounts"] = [{"username": u.get("username", ""), "name": u.get("name", ""), "role": u.get("role", ""),
                        "disabled": bool(u.get("disabled")), "mustChangePassword": bool(u.get("mustChangePassword")),
                        "resettable": u.get("role") != "admin" and u.get("id") != page.get("you")} for u in rows]
    out["admins"] = [u.get("username", "") for u in rows if u.get("role") == "admin" and not u.get("disabled")]
    out["tempPasswordMin"] = int(page.get("tempPasswordMin") or TEMP_MIN)
    return out


def reset_password(request: Request, username: str, password: str, confirm: str) -> dict[str, Any]:
    name = (username or "").strip().lower()
    if not name:
        raise ResetError(400, "Say whose password to reset.")
    if password != confirm:
        raise ResetError(400, "The new passwords don't match.")
    origin, cookie, s = _session(request)
    page = _users(origin, cookie)
    if page is None:
        raise ResetError(403, "Only a hub admin resets a password. James changes his own on his Change password page.")
    rows = [u for u in page.get("users", []) if isinstance(u, dict)]
    user = next((u for u in rows if str(u.get("username", "")).lower() == name), None)
    if user is None:
        raise ResetError(404, f"No account {username!r} on this hub.")
    if user.get("id") == page.get("you"):
        raise ResetError(400, "That's your own account: change your password on the hub's account page.")
    if user.get("role") == "admin":
        raise ResetError(400, "Admin passwords aren't reset from here (so nobody is locked out); use the hub's Users page.")
    least = int(page.get("tempPasswordMin") or TEMP_MIN)
    if len(password) < least:
        raise ResetError(400, f"The temporary password needs at least {least} characters.")
    status, out = _hub(origin, "POST", f"/auth/api/users/{urllib.parse.quote(str(user.get('id', '')), safe='')}", cookie,
                       {"action": "password", "password": password}, str(s.get("csrf") or ""))
    if status == 200 and out.get("ok", True) is not False:
        return {"ok": True, "username": user.get("username", ""),
                "message": out.get("message") or f"Temporary password set for {user.get('username', '')}: they pick their own at their next sign-in."}
    if status == 401:
        raise ResetError(401, f"The hub session has ended. Sign in again at {origin}/auth/login.")
    if status == 403:
        raise ResetError(403, _message(out, "Only a hub admin resets a password."))
    raise ResetError(400 if status < 500 else 502, _message(out, "The hub didn't reset the password."))


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/landing/access")
async def get_access(request: Request) -> dict[str, Any]:
    try:
        return await run_in_threadpool(access, request)
    except ResetError as e:
        raise HTTPException(e.status, e.message) from None


class ResetIn(BaseModel):
    username: str = ""
    password: str = ""
    confirm: str = ""


@router.post("/landing/access/reset-password")
async def post_reset_password(request: Request, body: ResetIn) -> dict[str, Any]:
    try:
        return await run_in_threadpool(reset_password, request, body.username, body.password, body.confirm)
    except ResetError as e:
        raise HTTPException(e.status, e.message) from None
