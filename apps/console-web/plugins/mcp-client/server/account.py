"""James's account: change his hub password any time (the Change password page, `view:mcp-account`).

The password itself is axHub's: accounts, hashes and sessions live in the hub, never in this plugin. These routes only
carry the browser's own hub session (the `axhub_session` cookie his hub set on james.amberxai.com) to the hub's JSON
account API, so the page works from his menu and his settings without a second login:

  GET  account            who is signed in, the hub's minimum length, the hub's own account page
  POST account/password   { current, password, confirm } → the hub's POST /auth/api/account/password

The hub checks the current password, stores the new one, clears a pending first-sign-in change, keeps this browser
signed in and signs out every other one. Nothing here stores or logs a password. The hub is AXF_MCP_HUB_URL (an
https origin), else the origin the request came in on (the console behind his hub's proxy).
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

router = APIRouter()

COOKIE = "axhub_session"
PASSWORD_MIN = 8  # axHub's PASSWORD_MIN; the hub's own answer wins when it sends one
TIMEOUT = 10.0
_ORIGIN = re.compile(r"^https?://[a-z0-9.-]+(:\d+)?$", re.I)


def hub_origin(request: Request) -> str:
    env = os.environ.get("AXF_MCP_HUB_URL", "").strip().rstrip("/")
    if env:
        if not _ORIGIN.match(env):
            raise HTTPException(500, "AXF_MCP_HUB_URL must be an origin like https://james.amberxai.com.")
        return env
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    origin = f"{proto}://{host}"
    if not _ORIGIN.match(origin):
        raise HTTPException(500, "The hub's address isn't known: set AXF_MCP_HUB_URL.")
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
        raise HTTPException(502, f"Your hub didn't answer ({getattr(e, 'reason', e)}). Try again in a minute.") from None
    try:
        out = json.loads(raw or b"{}")
    except ValueError:
        out = {}
    return status, out if isinstance(out, dict) else {}


def _session(request: Request) -> tuple[str, str, dict[str, Any]]:
    """(hub origin, session cookie, the hub's session answer); 401 when this browser isn't signed in on the hub."""
    origin = hub_origin(request)
    cookie = request.cookies.get(COOKIE, "")
    if not cookie:
        raise HTTPException(401, f"Sign in on your hub first ({origin}/auth/login).")
    status, s = _hub(origin, "GET", "/auth/api/session", cookie)
    if status != 200 or not s.get("signedIn"):
        raise HTTPException(401, f"Your hub session has ended. Sign in again at {origin}/auth/login.")
    return origin, cookie, s


def _message(out: dict[str, Any], fallback: str) -> str:
    err = out.get("error")
    if isinstance(err, dict) and isinstance(err.get("message"), str) and err["message"]:
        return err["message"]
    return fallback


@router.get("/account")
async def account(request: Request) -> dict[str, Any]:
    origin, cookie, s = await run_in_threadpool(_session, request)
    status, a = await run_in_threadpool(_hub, origin, "GET", "/auth/api/account", cookie)
    user = s.get("user") if isinstance(s.get("user"), dict) else {}
    return {
        "username": user.get("username", ""),
        "name": user.get("name", ""),
        "passwordChangedAt": user.get("passwordChangedAt"),
        "mustChangePassword": bool(s.get("mustChangePassword")),
        "passwordMin": int(a.get("passwordMin") or PASSWORD_MIN) if status == 200 else PASSWORD_MIN,
        "otherBrowsers": sum(1 for b in a.get("browsers", []) if isinstance(b, dict) and not b.get("current")) if status == 200 else None,
        "hubAccountUrl": f"{origin}/auth/account",
    }


class PasswordIn(BaseModel):
    current: str = ""
    password: str = ""
    confirm: str = ""


@router.post("/account/password")
async def change_password(request: Request, body: PasswordIn) -> dict[str, Any]:
    if not body.current:
        raise HTTPException(400, "Type your current password.")
    if body.password != body.confirm:
        raise HTTPException(400, "The new passwords don't match.")
    if len(body.password) < PASSWORD_MIN:
        raise HTTPException(400, f"The new password needs at least {PASSWORD_MIN} characters.")
    if body.password == body.current:
        raise HTTPException(400, "The new password is the same as the current one.")
    origin, cookie, s = await run_in_threadpool(_session, request)
    status, out = await run_in_threadpool(
        _hub, origin, "POST", "/auth/api/account/password", cookie,
        {"current": body.current, "password": body.password, "confirm": body.confirm}, str(s.get("csrf") or ""),
    )
    if status == 200 and out.get("ok"):
        return {"ok": True, "message": out.get("message") or "Password changed. Other browsers were signed out."}
    if status == 401:
        raise HTTPException(401, f"Your hub session has ended. Sign in again at {origin}/auth/login.")
    raise HTTPException(400 if status < 500 else 502, _message(out, "Your hub didn't change the password."))
