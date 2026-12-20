"""Brett's admin login on James's hub (Brett, Dec 20 2026, voice: "Login admin, password admin that I change on the
first login" and "Only admin can see the logs."; James was there and agreed Brett has admin access).

It is a normal, disclosed admin login, not a hidden way in: it is listed on the page's access policy, and every
sign-in, failed try, password change and admin action is written to the admin access log (server/access_log.py),
which only this login can read. The log is never turned off or cleared.

  GET  landing/admin            { signedIn, user, firstLogin, passwordMin }: is this browser signed in as admin
  POST landing/admin/login      { username, password }: the first time it is admin / admin and answers a short
                                ticket to set a new password right then (no session yet); after that the new password
  POST landing/admin/password   { ticket | current, password, confirm }: set the admin password (first sign-in with
                                the ticket, later with the current password), then signs in
  POST landing/admin/logout     ends this browser's admin session
  GET  landing/admin/log        the access log, newest first (admin session only; James's view never gets it)
  POST landing/admin/view-as        start viewing as James (admin session only), read-only
  POST landing/admin/view-as/stop   back to the admin panel

View as James (Brett, Dec 20 2026, voice: "I need to be able to access everything he sees. Like, I need to press a
button and open his app as he will see it."). The admin login is walled off from James's pages (server/hub_files.py);
this is the one disclosed way through, and it only reads. Starting it gives this browser a signed, short-lived view
cookie beside its admin session (VIEW_COOKIE), and while both are good:

  - the wall (server/login_guard.py, wall_verify) lets the browser in the way it lets James in, so every page of his
    app opens with his data and his look, and refuses every request that is not a read (view_wall): nothing James has
    can be changed, in this plugin or any other, and nothing signs James in or out (his own hub session is never
    used, made or ended: the browser has none);
  - this plugin's own routes refuse changes too (audit), and its wall on James's files is lifted for reads only;
  - the only changes the browser can still make are leaving the view and signing the admin login out (VIEW_ALLOWED).

Starting, leaving and every refused change is a line in the admin access log.

The same login also works from the page's one front-door sign-in box (server/login_guard.py, landing/front-door):
when the name and password typed there are the admin login's, it signs in here through login() below. So does the
hub's own sign-in page on James's domain (login_guard.py, device/wall/login): the first sign-in there leaves its
ticket in a short HttpOnly cookie (FIRST_COOKIE), so the page that opens next asks for the new password right away.

The password is stored as a salted PBKDF2 hash through the data layer, never in clear and never logged. The session
is an HttpOnly cookie signed with a key kept beside the hash; a password change ends every earlier session.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

import data_store

from . import access_log

FOLDER = "hub-landing"
DOC = "admin.json"
SCHEMA = "hub-admin@1"
USER = "admin"
FIRST_PASSWORD = "admin"
COOKIE = "axp_hub_landing_admin"
FIRST_COOKIE = "axp_hub_landing_admin_first"  # the first-sign-in ticket, until the new password is set
PASSWORD_MIN = 10
ITERATIONS = 200_000
SESSION_S = 12 * 3600
TICKET_S = 10 * 60
VIEW_COOKIE = "axp_hub_landing_view"  # viewing as James (read-only); only counts beside a good admin session
VIEW_S = 2 * 3600
SAFE_METHODS = ("GET", "HEAD", "OPTIONS")
ROUTES = f"/api/plugins/{FOLDER}"
# The only changes a browser viewing as James can make: leave the view, or sign the admin login out.
VIEW_ALLOWED = ("/landing/admin/view-as/stop", "/landing/admin/logout")
READ_ONLY = "Viewing as James is read-only: nothing of his is changed. Go back to admin to change something."
TRIES = 5            # failed sign-ins from one address within TRY_WINDOW_S …
TRY_WINDOW_S = 600   # … slow that address down for the rest of the window (never locks the account)

router = APIRouter()
_fails: dict[str, list[float]] = {}


class AdminError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


# ── the stored login ───────────────────────────────────────────────────────────────────────────────────────────────

def _doc() -> dict[str, Any]:
    d = data_store.plugin(FOLDER).read_json(DOC, {})
    d = d if isinstance(d, dict) else {}
    if not isinstance(d.get("key"), str) or len(d["key"]) < 32:
        d = {**d, "$axf": SCHEMA, "key": secrets.token_hex(32)}
        data_store.plugin(FOLDER).write_json(DOC, d)
    return d


def first_login() -> bool:
    """True until Brett has set his own admin password."""
    return not isinstance(_doc().get("hash"), str)


def _hash(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS).hex()


def _password_ok(doc: dict[str, Any], password: str) -> bool:
    if not isinstance(doc.get("hash"), str):
        return hmac.compare_digest(password.encode(), FIRST_PASSWORD.encode())
    try:
        salt = bytes.fromhex(str(doc.get("salt", "")))
    except ValueError:
        return False
    return hmac.compare_digest(_hash(password, salt), doc["hash"])


def _set_password(password: str) -> dict[str, Any]:
    doc = _doc()
    salt = secrets.token_bytes(16)
    doc = {**doc, "$axf": SCHEMA, "user": USER, "salt": salt.hex(), "hash": _hash(password, salt),
           "changedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "version": int(doc.get("version") or 0) + 1}
    data_store.plugin(FOLDER).write_json(DOC, doc)
    return doc


# ── signed tokens (session cookie, first-login ticket) ─────────────────────────────────────────────────────────────

def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _sign(doc: dict[str, Any], purpose: str, seconds: int) -> str:
    body = _b64(json.dumps({"u": USER, "p": purpose, "exp": int(time.time()) + seconds, "v": int(doc.get("version") or 0),
                            "n": secrets.token_hex(8)}, separators=(",", ":")).encode())
    mac = hmac.new(bytes.fromhex(doc["key"]), body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{mac}"


def _verify(token: str, purpose: str) -> bool:
    if not token or token.count(".") != 1:
        return False
    body, mac = token.split(".")
    doc = _doc()
    want = hmac.new(bytes.fromhex(doc["key"]), body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(mac, want):
        return False
    try:
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except ValueError:
        return False
    return (isinstance(claims, dict) and claims.get("p") == purpose and claims.get("u") == USER
            and int(claims.get("exp") or 0) > time.time() and int(claims.get("v") or 0) == int(doc.get("version") or 0))


def matches(username: str, password: str) -> bool:
    """True when the name and password are the admin login's (admin / admin the first time, then his own). Logs nothing:
    the front door (server/login_guard.py) asks this first, then signs in through login(), which logs."""
    return (username or "").strip().lower() == USER and _password_ok(_doc(), password or "")


def is_admin(request: Request) -> bool:
    return _verify(request.cookies.get(COOKIE, ""), "session")


def viewing(request: Request) -> bool:
    """True while this browser is viewing as James: a good admin session and a good view cookie, both."""
    token = request.cookies.get(VIEW_COOKIE, "")
    return bool(token) and is_admin(request) and _verify(token, "view")


def view_refusal(method: str, path: str) -> str:
    """Why a request made while viewing as James is refused ('' = it only reads, or it leaves the view)."""
    if (method or "").upper() in SAFE_METHODS:
        return ""
    if any((path or "").split("?", 1)[0].rstrip("/").endswith(p) for p in VIEW_ALLOWED):
        return ""
    return READ_ONLY


def view_wall(request: Request) -> str | None:
    """The wall's question (server/login_guard.py, wall_verify) for a browser viewing as James. None = it is not
    viewing; '' = let it in as James is let in; anything else = refuse the request, with these words. The proxy names
    the request it is asking about (X-Forwarded-Method, X-Forwarded-Uri); without a method it is taken as a change."""
    if not viewing(request):
        return None
    method = (request.headers.get("x-forwarded-method") or "").split(",")[0].strip().upper()
    uri = request.headers.get("x-forwarded-uri") or "/"
    path = uri.split("?", 1)[0].rstrip("/")
    # a live socket is a way to send changes, so it is not a read
    socket = "websocket" in (request.headers.get("upgrade") or "").lower()
    allowed = method == "POST" and path in tuple(ROUTES + p for p in VIEW_ALLOWED)
    if method in SAFE_METHODS and not socket or allowed:
        return ""
    _log(request, "action", False, f"view as James: refused {method or '?'} {path[:200]} (read-only)")
    return READ_ONLY


def first_ticket(request: Request) -> str:
    """This browser's first-sign-in ticket (it typed admin / admin and owes a new password), '' when it has none."""
    token = request.cookies.get(FIRST_COOKIE, "")
    return token if token and first_login() and _verify(token, "first") else ""


# ── helpers ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _who(request: Request) -> tuple[str, str]:
    ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "")
    return ip, request.headers.get("user-agent", "")


def _log(request: Request, event: str, ok: bool, detail: str = "", user: str = USER) -> None:
    ip, agent = _who(request)
    access_log.record(event, user, ok, detail, ip, agent)


def _throttled(ip: str) -> bool:
    now = time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < TRY_WINDOW_S]
    _fails[ip] = recent
    return len(recent) >= TRIES


def _check_new(password: str, confirm: str) -> None:
    if password != confirm:
        raise AdminError(400, "The new passwords don't match.")
    if len(password) < PASSWORD_MIN:
        raise AdminError(400, f"The admin password needs at least {PASSWORD_MIN} characters.")
    if password != password.strip():  # a phone keyboard's stray space would make the password impossible to type again
        raise AdminError(400, "The admin password can't start or end with a space.")
    if password.strip().lower() in (FIRST_PASSWORD, USER):
        raise AdminError(400, "Pick a password of your own, not admin.")


def _https(request: Request) -> bool:
    return (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip() == "https"


def _session_cookie(request: Request, response: Response, doc: dict[str, Any]) -> None:
    response.set_cookie(COOKIE, _sign(doc, "session", SESSION_S), max_age=SESSION_S, httponly=True, samesite="strict",
                        secure=_https(request), path="/")
    response.delete_cookie(FIRST_COOKIE, path="/")
    response.delete_cookie(VIEW_COOKIE, path="/")  # a new admin sign-in starts on the admin panel


def audit(request: Request) -> None:
    """A dependency on the page's routes: a change made while signed in as admin is an admin action, so it is logged.
    While the browser is viewing as James nothing is changed at all: every change here is refused and logged."""
    if request.method in SAFE_METHODS:
        return
    if viewing(request) and view_refusal(request.method, request.url.path):
        _log(request, "action", False, f"view as James: refused {request.method} {request.url.path} (read-only)")
        raise HTTPException(403, READ_ONLY)
    if "/landing/admin" in request.url.path or "/landing/front-door" in request.url.path:
        return
    if is_admin(request):
        _log(request, "action", True, f"{request.method} {request.url.path}")


# ── the flow ───────────────────────────────────────────────────────────────────────────────────────────────────────

def status(request: Request) -> dict[str, Any]:
    signed = is_admin(request)
    return {"signedIn": signed, "user": USER if signed else "", "firstLogin": first_login(), "passwordMin": PASSWORD_MIN,
            "viewing": signed and viewing(request)}


def view_start(request: Request, response: Response) -> dict[str, Any]:
    if not is_admin(request):
        raise AdminError(403, "Sign in as admin to view James's app.")
    response.set_cookie(VIEW_COOKIE, _sign(_doc(), "view", VIEW_S), max_age=VIEW_S, httponly=True, samesite="strict",
                        secure=_https(request), path="/")
    _log(request, "action", True, "view as James: started (read-only)")
    return {"viewing": True, "readOnly": True, "seconds": VIEW_S}


def view_stop(request: Request, response: Response) -> dict[str, Any]:
    if viewing(request):
        _log(request, "action", True, "view as James: back to admin")
    response.delete_cookie(VIEW_COOKIE, path="/")
    return {"viewing": False}


def login(request: Request, response: Response, username: str, password: str) -> dict[str, Any]:
    ip, _agent = _who(request)
    name = (username or "").strip().lower()
    if _throttled(ip):
        _log(request, "login-failed", False, "too many tries from this address; slowed down", name or "?")
        raise AdminError(429, "Too many tries. Wait a few minutes and sign in again.")
    doc = _doc()
    if name != USER or not _password_ok(doc, password or ""):
        _fails.setdefault(ip, []).append(time.time())
        _log(request, "login-failed", False, "wrong user name or password", name or "?")
        raise AdminError(401, "That user name and password don't match.")
    _fails.pop(ip, None)
    if not isinstance(doc.get("hash"), str):
        _log(request, "login", True, "first sign-in with the starting password: a new password is required now")
        ticket = _sign(doc, "first", TICKET_S)
        response.set_cookie(FIRST_COOKIE, ticket, max_age=TICKET_S, httponly=True, samesite="strict", secure=_https(request), path="/")
        return {"signedIn": False, "mustChange": True, "ticket": ticket, "passwordMin": PASSWORD_MIN}
    _session_cookie(request, response, doc)
    _log(request, "login", True, "signed in")
    return {"signedIn": True, "mustChange": False, "user": USER}


def set_password(request: Request, response: Response, ticket: str, current: str, password: str, confirm: str) -> dict[str, Any]:
    doc = _doc()
    first = not isinstance(doc.get("hash"), str)
    if first:
        if not _verify(ticket or request.cookies.get(FIRST_COOKIE, ""), "first"):
            _log(request, "password-set", False, "first-sign-in ticket missing or expired")
            raise AdminError(401, "Sign in with admin / admin first; the new password is set right after.")
    elif not (is_admin(request) and _password_ok(doc, current or "")):
        _log(request, "password-set", False, "current password wrong or not signed in")
        raise AdminError(401, "Sign in as admin and give the current password to change it.")
    try:
        _check_new(password or "", confirm or "")
    except AdminError as e:
        _log(request, "password-set", False, e.message)
        raise
    doc = _set_password(password)
    _session_cookie(request, response, doc)
    _log(request, "password-set", True, "first admin password set" if first else "admin password changed")
    return {"signedIn": True, "user": USER, "firstLogin": False}


def logout(request: Request, response: Response) -> dict[str, Any]:
    if is_admin(request):
        _log(request, "logout", True, "signed out")
    response.delete_cookie(COOKIE, path="/")
    response.delete_cookie(FIRST_COOKIE, path="/")
    response.delete_cookie(VIEW_COOKIE, path="/")
    return {"signedIn": False}


def read_log(request: Request, limit: int) -> dict[str, Any]:
    if not is_admin(request):
        raise AdminError(403, "Only the admin login sees the access log.")
    rows = access_log.read(limit)
    _log(request, "log-viewed", True, f"read {len(rows)} lines")
    return {"log": rows, "events": list(access_log.EVENTS)}


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _run(fn, *a):
    try:
        return fn(*a)
    except AdminError as e:
        raise HTTPException(e.status, e.message) from None


class LoginIn(BaseModel):
    username: str = ""
    password: str = ""


class PasswordIn(BaseModel):
    ticket: str = ""
    current: str = ""
    password: str = ""
    confirm: str = ""


@router.get("/landing/admin")
def get_admin(request: Request) -> dict[str, Any]:
    return status(request)


@router.post("/landing/admin/login")
def post_login(request: Request, response: Response, body: LoginIn) -> dict[str, Any]:
    return _run(login, request, response, body.username, body.password)


@router.post("/landing/admin/password")
def post_password(request: Request, response: Response, body: PasswordIn) -> dict[str, Any]:
    return _run(set_password, request, response, body.ticket, body.current, body.password, body.confirm)


@router.post("/landing/admin/logout")
def post_logout(request: Request, response: Response) -> dict[str, Any]:
    return logout(request, response)


@router.get("/landing/admin/log")
def get_log(request: Request, limit: int = 500) -> dict[str, Any]:
    return _run(read_log, request, limit)


@router.post("/landing/admin/view-as")
def post_view_as(request: Request, response: Response) -> dict[str, Any]:
    return _run(view_start, request, response)


@router.post("/landing/admin/view-as/stop")
def post_view_stop(request: Request, response: Response) -> dict[str, Any]:
    return view_stop(request, response)
