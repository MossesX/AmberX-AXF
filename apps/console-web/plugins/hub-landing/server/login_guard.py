"""Login protection on James's hub (Brett, Dec 20 2026, voice: no access code; Brett gets in with his own login. "Keeps
strangers out without keeping Brett out."). Two parts, mounted with the landing page at /api/plugins/hub-landing/:

1. Slow down, then pause, after wrong passwords or codes (Throttle). Counted per address and per kind of login, never
   per account: the first few wrong tries cost nothing, then each one waits longer (1 s, 2 s, 4 s, at most 8 s), and
   after PAUSE_AT wrong tries in WINDOW_S that address is paused for PAUSE_S (429 with Retry-After). A right answer
   clears the count. Nothing here locks an account, so a stranger hammering the page can't keep Brett or James out.
   It guards the admin login (landing.py wraps admin/login) and every two-step code below.

2. A two-step login James can turn on (TwoStep). Step one is his hub sign-in (axHub's wall and accounts, untouched);
   step two is a 6-digit code from an authenticator app (TOTP, RFC 6238: SHA-1, 30 s, 6 digits), asked once per hub
   sign-in. It is off until he turns it on himself; turning it on gives him 8 one-time recovery codes. Brett's admin
   login (server/admin_auth.py) never needs it and can turn it off for him if he loses his phone. With it on, the
   landing page and its routes answer 403 until the code is given (gate), and the page asks for it.

  GET  landing/two-step            { user, on, verified, pending, recoveryLeft, admin, users? } for this browser
  POST landing/two-step/start      a new secret and its otpauth:// address to scan (not on until turn-on)
  POST landing/two-step/turn-on    { code } from the app: on, with recovery codes (shown once), and this browser passes
  POST landing/two-step/verify     { code } (or a recovery code): this hub sign-in passes step two
  POST landing/two-step/turn-off   { code } (James) or { username } (Brett's admin login)

3. One front-door sign-in box (Brett, Dec 20 2026, voice: "I just want it to work in the same field."). The page's
   one login form takes James's hub login and Brett's admin login alike: when the name and password are the admin
   login's (server/admin_auth.py: admin / admin the first time, his own password after) it signs Brett in as admin
   right there; anything else is James's (or any hub account's) sign-in, posted to the hub's own /auth/login form from
   the server, and the hub's session cookie is handed to this browser, so the wall and the accounts stay axHub's.
   Wrong tries count once, behind the same slow-down-then-pause throttle (kind "front-door").

  GET  landing/front-door          { signedIn, as: admin | hub | "", user, firstLogin, passwordMin } for this browser
  POST landing/front-door/login    { username, password } → { as: "admin", signedIn, mustChange, ticket? }
                                   or { as: "hub", signedIn, user, next? } (next = the hub's choose-a-password page)

4. The hub's own sign-in page takes Brett's admin login too (Brett, Dec 20 2026: the admin login has to work from the
   first page). On James's domain the first page a signed-out browser gets is the hub's sign-in wall, not this page, so
   the proxy (assets/james-hub.compose.yml) hands two things to this container, on routes that need no console token
   (device_router, plugin.json "deviceRoutes"):

  POST device/wall/login   the hub's sign-in form (POST /auth/login on his domain). The admin login's name and password
                           sign Brett in here (admin / admin the first time: the page that opens next asks for his new
                           password) and send him to "/", the admin panel; anything else goes to the hub untouched,
                           straight to its container, and the hub's own answer goes back to the browser as it came.
  GET  device/wall/verify  the wall for a browser that carries the admin cookie: the proxy asks here instead of the
                           hub. A good admin session with no session on this hub is let in as a signed wall *user*
                           named admin holding only console.plugin.hub-landing, so the console opens this plugin's
                           routes for it and nothing else (no files, no terminal, no other plugin). While that browser
                           is viewing as James (server/admin_auth.py, view_wall) it is let in as James is, for reads
                           only: any request that would change something is refused right here with 403. A browser
                           that is signed in on this hub gets the hub's own wall answer, asked from here and passed back
                           as it came; anything else is sent to the hub's sign-in page and the dead cookies are dropped.

   "No session on this hub" is asked of the hub, never read off the cookie jar (Dec 20 2026, the real cause of admin /
   admin bouncing back to the sign-in page on Brett's phone): Brett's own hub sets its `axhub_session` cookie for every
   amberxai.com name, so his browser carries one to James's domain too. It is no session here, and it must not close
   the admin path.

   Only that minted admin caller is taken as a wall user here (gate): a hub user granted the plugin gets nothing, and
   before the new password is set the browser reaches the sign-in routes and the page document only.

The secret and the hashed recovery codes are kept through the data layer (data-store@1), never logged. Every try is a
line in the admin access log (server/access_log.py), without the code.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

import data_store
import wall  # the console's face of the wall (AXF_WALL_SECRET, AXF_TRUST_WALL); puts framework/python on the path
from axf_server.wall import sign as wall_sign

from . import access_log
from .admin_auth import PASSWORD_MIN as ADMIN_PASSWORD_MIN
from .admin_auth import USER as ADMIN_USER
from .admin_auth import COOKIE as ADMIN_COOKIE
from .admin_auth import FIRST_COOKIE as ADMIN_FIRST_COOKIE
from .admin_auth import AdminError, LoginIn, first_login, first_ticket, is_admin, view_wall, viewing
from .admin_auth import login as admin_login
from .admin_auth import matches as admin_matches
from .password_reset import COOKIE as HUB_COOKIE
from .password_reset import ResetError, _session, hub_cookies, hub_origin

FOLDER = "hub-landing"
DOC = "two-step.json"
SCHEMA = "hub-two-step@1"
COOKIE = "axp_hub_landing_step2"
ISSUER = "James's hub"
STEP_S = 30
DIGITS = 6
DRIFT = 1               # codes from one step before or after are taken too (phone clocks drift)
RECOVERY = 8
PASS_S = 12 * 3600      # step two lasts this long, and never past the hub sign-in it was given for
WHO_CACHE_S = 60        # who a hub session is, remembered this long so the gate doesn't ask the hub every request

FREE_TRIES = 3          # wrong tries that cost nothing
MAX_DELAY_S = 8.0       # the longest wait before a try is checked
PAUSE_AT = 10           # wrong tries in WINDOW_S before the address is paused
WINDOW_S = 15 * 60
PAUSE_S = 15 * 60

router = APIRouter()


class GuardError(Exception):
    def __init__(self, status: int, message: str, retry_after: int = 0) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.retry_after = retry_after


# ── 1. slow down, then pause ───────────────────────────────────────────────────────────────────────────────────────

class Throttle:
    """Wrong tries per key (address + kind of login), in memory: a restart forgets them, which never locks anyone out."""

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self.clock = clock
        self._fails: dict[str, list[float]] = {}
        self._paused: dict[str, float] = {}

    def _recent(self, key: str) -> list[float]:
        now = self.clock()
        rows = [t for t in self._fails.get(key, []) if now - t < WINDOW_S]
        if rows:
            self._fails[key] = rows
        else:
            self._fails.pop(key, None)
        return rows

    def paused_for(self, key: str) -> int:
        until = self._paused.get(key, 0.0)
        left = until - self.clock()
        if left <= 0:
            self._paused.pop(key, None)
            return 0
        return int(left) + 1

    def delay(self, key: str) -> float:
        """Seconds to wait before checking this try: 0 for the first FREE_TRIES wrong ones, then doubling to MAX_DELAY_S."""
        n = len(self._recent(key))
        if n < FREE_TRIES:
            return 0.0
        return float(min(MAX_DELAY_S, 2 ** (n - FREE_TRIES)))

    def check(self, key: str) -> float:
        """The wait before this try, or GuardError(429) while the address is paused."""
        left = self.paused_for(key)
        if left:
            mins = max(1, (left + 59) // 60)
            raise GuardError(429, f"Too many wrong tries from here. Try again in {mins} minute{'s' if mins != 1 else ''}.", left)
        return self.delay(key)

    def fail(self, key: str) -> None:
        rows = self._recent(key)
        rows.append(self.clock())
        self._fails[key] = rows
        if len(rows) >= PAUSE_AT:
            self._paused[key] = self.clock() + PAUSE_S
            self._fails.pop(key, None)

    def ok(self, key: str) -> None:
        self._fails.pop(key, None)
        self._paused.pop(key, None)

    def state(self, key: str) -> dict[str, Any]:
        return {"wrongTries": len(self._recent(key)), "delay": self.delay(key), "pausedFor": self.paused_for(key)}


throttle = Throttle()


def address(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "?")


async def guarded(request: Request, kind: str, attempt: Callable[[], Any], wrong: Callable[[Exception], bool]) -> Any:
    """Run `attempt` (blocking, in a thread) behind the throttle: wait first when there were wrong tries, refuse while
    paused, count it when `wrong(error)` says the error was a wrong password or code, clear the count on success."""
    key = f"{kind}|{address(request)}"
    wait = throttle.check(key)
    if wait:
        await asyncio.sleep(wait)
    try:
        out = await run_in_threadpool(attempt)
    except Exception as e:  # noqa: BLE001 - re-raised as it came, only counted
        if wrong(e):
            throttle.fail(key)
        raise
    throttle.ok(key)
    return out


# ── 2. two-step codes (TOTP) ───────────────────────────────────────────────────────────────────────────────────────

def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _key(secret: str) -> bytes:
    s = secret.strip().replace(" ", "").upper()
    return base64.b32decode(s + "=" * (-len(s) % 8))


def code_at(secret: str, step: int) -> str:
    mac = hmac.new(_key(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    n = (struct.unpack(">I", mac[off:off + 4])[0] & 0x7FFFFFFF) % (10 ** DIGITS)
    return str(n).zfill(DIGITS)


def match_step(secret: str, code: str, now: float | None = None, after: int = -1) -> int | None:
    """The time step the code belongs to (within DRIFT), newer than `after` so a code is used once; else None."""
    c = "".join(ch for ch in str(code or "") if ch.isdigit())
    if len(c) != DIGITS:
        return None
    cur = int((time.time() if now is None else now) // STEP_S)
    for step in range(cur - DRIFT, cur + DRIFT + 1):
        if step > after and hmac.compare_digest(code_at(secret, step), c):
            return step
    return None


def otpauth(secret: str, user: str) -> str:
    label = urllib.parse.quote(f"{ISSUER}:{user}")
    q = urllib.parse.urlencode({"secret": secret, "issuer": ISSUER, "algorithm": "SHA1", "digits": DIGITS, "period": STEP_S})
    return f"otpauth://totp/{label}?{q}"


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.strip().lower().replace("-", "").encode()).hexdigest()


def _recovery_codes() -> list[str]:
    return [f"{secrets.token_hex(3)}-{secrets.token_hex(3)}" for _ in range(RECOVERY)]


# ── the stored settings ────────────────────────────────────────────────────────────────────────────────────────────

def _doc() -> dict[str, Any]:
    d = data_store.plugin(FOLDER).read_json(DOC, {})
    d = d if isinstance(d, dict) else {}
    if not isinstance(d.get("key"), str) or len(d["key"]) < 32:
        d = {**d, "$axf": SCHEMA, "key": secrets.token_hex(32)}
        _save(d)
    if not isinstance(d.get("users"), dict):
        d["users"] = {}
    return d


def _save(d: dict[str, Any]) -> None:
    data_store.plugin(FOLDER).write_json(DOC, {**d, "$axf": SCHEMA})


def _user(d: dict[str, Any], name: str) -> dict[str, Any]:
    u = d["users"].get(name)
    return u if isinstance(u, dict) else {}


def is_on(name: str) -> bool:
    return bool(name) and _user(_doc(), name).get("on") is True


# ── who this browser is on the hub, and the step-two pass ──────────────────────────────────────────────────────────

_who: dict[str, tuple[str, float]] = {}


def _cookie_id(cookie: str) -> str:
    return hashlib.sha256(cookie.encode()).hexdigest()[:32]


def hub_user(request: Request, fresh: bool = False) -> str:
    """The hub account this browser is signed in as ('' when it isn't, or the hub can't say)."""
    cookies = hub_cookies(request)  # all of them: another hub's cookie can come under the same name
    if not cookies:
        return ""
    cid = _cookie_id("|".join(cookies))
    hit = _who.get(cid)
    if hit and not fresh and hit[1] > time.time():
        return hit[0]
    try:
        _o, _c, s = _session(request)
    except ResetError as e:
        _who.pop(cid, None)
        if e.status == 401:  # the hub said this cookie is no session of its own (ended, or another hub's): remembered too
            if len(_who) > 500:
                _who.clear()
            _who[cid] = ("", time.time() + WHO_CACHE_S)
        return ""
    u = s.get("user")
    name = str((u.get("username") if isinstance(u, dict) else None) or s.get("username") or "").strip().lower()
    if len(_who) > 500:
        _who.clear()
    _who[cid] = (name, time.time() + WHO_CACHE_S)
    return name


def hub_session(request: Request) -> bool:
    """True when this browser is signed in on this hub. A cookie alone doesn't say so: Brett's own hub sets its session
    cookie for every amberxai.com name, so his browser carries one here that this hub has never heard of."""
    return bool(request.cookies.get(HUB_COOKIE)) and bool(hub_user(request))


def _sign(d: dict[str, Any], claims: dict[str, Any]) -> str:
    body = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode()).rstrip(b"=").decode()
    return f"{body}.{hmac.new(bytes.fromhex(d['key']), body.encode(), hashlib.sha256).hexdigest()}"


def _pass_ok(request: Request, name: str) -> bool:
    token = request.cookies.get(COOKIE, "")
    if not token or token.count(".") != 1:
        return False
    body, mac = token.split(".")
    d = _doc()
    if not hmac.compare_digest(mac, hmac.new(bytes.fromhex(d["key"]), body.encode(), hashlib.sha256).hexdigest()):
        return False
    try:
        c = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except ValueError:
        return False
    hub = request.cookies.get(HUB_COOKIE, "")
    return (isinstance(c, dict) and c.get("u") == name and bool(hub) and c.get("h") == _cookie_id(hub)
            and int(c.get("exp") or 0) > time.time() and int(c.get("v") or 0) == int(_user(d, name).get("version") or 0))


def _give_pass(request: Request, response: Response, name: str) -> None:
    d = _doc()
    hub = request.cookies.get(HUB_COOKIE, "")
    token = _sign(d, {"u": name, "h": _cookie_id(hub), "exp": int(time.time()) + PASS_S,
                      "v": int(_user(d, name).get("version") or 0), "n": secrets.token_hex(6)})
    https = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip() == "https"
    response.set_cookie(COOKIE, token, max_age=PASS_S, httponly=True, samesite="strict", secure=https, path="/")


def needs_code(request: Request) -> bool:
    """True when this browser's hub account has two-step on and hasn't given its code for this hub sign-in."""
    if is_admin(request):
        return False  # Brett's own login never needs James's second step
    name = hub_user(request)
    return bool(name) and is_on(name) and not _pass_ok(request, name)


def gate(request: Request) -> None:
    """A dependency on the page's routes: with two-step on, nothing but the sign-in routes answers until the code is given.
    Requests without a hub session (the console's token, axHub's tools) and Brett's admin login pass as before."""
    path = request.url.path
    sign_in = any(p in path for p in ("/landing/two-step", "/landing/admin", "/landing/front-door"))
    c = getattr(request.state, "axf_user", None)
    if c is not None and not getattr(c, "admin", False):
        # A wall *user* here is only ever Brett's admin login, let in by wall_verify below. Anyone else is refused, and
        # until the new password is set the browser gets the sign-in routes and the page document, nothing more.
        if getattr(c, "name", "") != WALL_USER or hub_session(request):
            raise HTTPException(403, "Admins only.")
        if not is_admin(request) and not (first_ticket(request) and (sign_in or (request.method == "GET" and path.endswith("/landing")))):
            raise HTTPException(403, "Sign in as admin first.")
    if sign_in or request.method == "OPTIONS":
        return
    if not request.cookies.get(HUB_COOKIE):
        return
    if needs_code(request):
        raise HTTPException(403, "Two-step sign-in is on: give the code from your authenticator app first.")


def _log(request: Request, ok: bool, detail: str, user: str) -> None:
    access_log.record("login" if ok else "login-failed", user or "?", ok, f"two-step: {detail}", address(request),
                      request.headers.get("user-agent", ""))


# ── the flow ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _signed_in(request: Request) -> str:
    name = hub_user(request, fresh=True)
    if not name:
        raise GuardError(401, "Sign in on the hub first.")
    return name


def status(request: Request) -> dict[str, Any]:
    admin = is_admin(request)
    name = hub_user(request)
    d = _doc()
    u = _user(d, name) if name else {}
    out: dict[str, Any] = {"$axf": SCHEMA, "user": name, "on": u.get("on") is True, "pending": bool(u.get("pending")),
                           "verified": (not name) or admin or u.get("on") is not True or _pass_ok(request, name),
                           "recoveryLeft": len(u.get("recovery") or []) if u.get("on") else 0, "admin": admin,
                           "throttle": throttle.state(f"two-step|{address(request)}")}
    if admin:
        out["users"] = [{"username": k, "on": isinstance(v, dict) and v.get("on") is True} for k, v in sorted(d["users"].items())]
    return out


def start(request: Request) -> dict[str, Any]:
    name = _signed_in(request)
    d = _doc()
    u = _user(d, name)
    if u.get("on") and not _pass_ok(request, name):
        raise GuardError(403, "Two-step sign-in is already on: give your code first.")
    secret = new_secret()
    d["users"][name] = {**u, "pending": secret}
    _save(d)
    return {"user": name, "secret": secret, "uri": otpauth(secret, name), "digits": DIGITS, "period": STEP_S}


def turn_on(request: Request, response: Response, code: str) -> dict[str, Any]:
    name = _signed_in(request)
    d = _doc()
    u = _user(d, name)
    pending = u.get("pending")
    if not isinstance(pending, str):
        raise GuardError(400, "Start the set-up first, then type the code your app shows.")
    step = match_step(pending, code)
    if step is None:
        _log(request, False, "wrong code while turning it on", name)
        raise GuardError(401, "That code doesn't match. Type the 6 digits your app shows now.")
    codes = _recovery_codes()
    d["users"][name] = {"on": True, "secret": pending, "lastStep": step, "recovery": [_hash_code(c) for c in codes],
                        "version": int(u.get("version") or 0) + 1, "since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    _save(d)
    _give_pass(request, response, name)
    _log(request, True, "turned on", name)
    return {"on": True, "recovery": codes}


def _code_ok(d: dict[str, Any], name: str, code: str) -> str:
    """'code' or 'recovery' when it is right (and spends it), '' when it isn't."""
    u = _user(d, name)
    secret = u.get("secret")
    if not isinstance(secret, str):
        return ""
    step = match_step(secret, code, after=int(u.get("lastStep") or -1))
    if step is not None:
        u["lastStep"] = step
        _save(d)
        return "code"
    h = _hash_code(code or "")
    rec = [x for x in (u.get("recovery") or []) if isinstance(x, str)]
    hit = next((x for x in rec if hmac.compare_digest(x, h)), None)
    if hit:
        u["recovery"] = [x for x in rec if x != hit]
        _save(d)
        return "recovery"
    return ""


def verify(request: Request, response: Response, code: str) -> dict[str, Any]:
    name = _signed_in(request)
    d = _doc()
    if _user(d, name).get("on") is not True:
        return {"verified": True, "on": False}
    how = _code_ok(d, name, code)
    if not how:
        _log(request, False, "wrong code", name)
        raise GuardError(401, "That code doesn't match. Type the 6 digits your app shows now, or a recovery code.")
    _give_pass(request, response, name)
    left = len(_user(_doc(), name).get("recovery") or [])
    _log(request, True, "recovery code used" if how == "recovery" else "code accepted", name)
    return {"verified": True, "on": True, "usedRecovery": how == "recovery", "recoveryLeft": left}


def turn_off(request: Request, response: Response, code: str, username: str) -> dict[str, Any]:
    d = _doc()
    if is_admin(request) and username:
        name = username.strip().lower()
        if name not in d["users"]:
            raise GuardError(404, f"{username!r} hasn't set up two-step sign-in.")
        d["users"].pop(name, None)
        _save(d)
        _log(request, True, f"turned off for {name} by the admin login", "admin")
        return {"on": False, "user": name}
    name = _signed_in(request)
    if _user(d, name).get("on") is not True:
        d["users"].pop(name, None)
        _save(d)
        return {"on": False, "user": name}
    if not _code_ok(d, name, code):
        _log(request, False, "wrong code while turning it off", name)
        raise GuardError(401, "Give a code from your app (or a recovery code) to turn two-step sign-in off.")
    d = _doc()
    d["users"].pop(name, None)
    _save(d)
    response.delete_cookie(COOKIE, path="/")
    _log(request, True, "turned off", name)
    return {"on": False, "user": name}


# ── 3. the front door: one sign-in box for James's hub login and Brett's admin login ─────────────────────────────

HUB_COOKIE_RE = re.compile(rf"(?:^|,\s*){HUB_COOKIE}=([^;,\s]+)")
HUB_TIMEOUT = 10.0
WRONG = "That user name and password don't match."
RELAY_HEADER = "X-Axf-Wall-Relay"  # on every sign-in this server posts to the hub: the proxy never hands it back here
_DIRECT = re.compile(r"^https?://[A-Za-z0-9.-]+(?::\d{1,5})?$")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):  # noqa: D401 - the hub's 303 is the answer, never followed
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _post_hub_login(request: Request, body: bytes, browser: bool = False) -> tuple[int, Any, bytes]:
    """POST the hub's sign-in form → (status, headers, body). With AXF_WALL_HUB_DIRECT set (James's stack) it goes
    straight to the hub's container under the hub's public Host, so the hub sees the visitor's own address and the
    proxy's sign-in route is never crossed twice; otherwise to the hub's public address. `browser` passes the
    visitor's own cookies and headers along (the hub's form posted through this server)."""
    origin = hub_origin(request)
    direct = os.environ.get("AXF_WALL_HUB_DIRECT", "").strip().rstrip("/")
    if direct and not _DIRECT.match(direct):
        raise ResetError(500, "AXF_WALL_HUB_DIRECT must be an address like http://axhub-james:8080.")
    req = urllib.request.Request((direct or origin) + "/auth/login", data=body, method="POST")
    req.add_header("Content-Type", (browser and request.headers.get("content-type")) or "application/x-www-form-urlencoded")
    req.add_header("Accept", (browser and request.headers.get("accept")) or "text/html")
    req.add_header("Origin", origin)
    req.add_header("X-Forwarded-For", address(request))
    req.add_header(RELAY_HEADER, "1")
    if direct:
        host = urllib.parse.urlsplit(origin)
        req.add_header("Host", host.netloc)
        req.add_header("X-Forwarded-Host", host.netloc)
        req.add_header("X-Forwarded-Proto", host.scheme)
    if browser:
        for name in ("cookie", "user-agent", "accept-language", "referer"):
            if request.headers.get(name):
                req.add_header(name.title(), request.headers[name])
    try:
        with _opener.open(req, timeout=HUB_TIMEOUT) as r:
            return r.status, r.headers, r.read(HUB_BODY_MAX)
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read(HUB_BODY_MAX)


def hub_sign_in(request: Request, username: str, password: str) -> dict[str, Any]:
    """The hub's own sign-in form (POST /auth/login), posted from the server with the hub's Origin, as the console's
    hub relay does. → { ok, cookies (the hub's Set-Cookie lines), cookie, next } or { ok: False, status, message }."""
    data = urllib.parse.urlencode({"username": username, "password": password, "rd": "/"}).encode()
    try:
        origin = hub_origin(request)
        status, headers, _body = _post_hub_login(request, data)
    except ResetError as e:
        return {"ok": False, "status": e.status, "message": e.message}
    except (urllib.error.URLError, OSError) as e:
        return {"ok": False, "status": 502, "message": f"The hub didn't answer ({getattr(e, 'reason', e)}). Try again in a minute."}
    lines = [v for v in (headers.get_all("Set-Cookie") or []) if v]
    cookie = next((m.group(1) for v in lines for m in [HUB_COOKIE_RE.search(v)] if m), "")
    where = headers.get("Location") or ""
    if cookie and status in (302, 303):
        nxt = ""
        if "/auth/first" in where:  # the hub's temporary-password flow: James picks his own password there
            nxt = where if where.startswith(origin + "/") else origin + where if where.startswith("/") else ""
        return {"ok": True, "cookies": lines, "cookie": cookie, "next": nxt}
    if "err=busy" in where or status == 429:
        return {"ok": False, "status": 429, "message": "The hub is slowing sign-ins down right now. Try again in a minute."}
    return {"ok": False, "status": 401, "message": WRONG}


def front_door_status(request: Request) -> dict[str, Any]:
    admin = is_admin(request)
    if admin and viewing(request):
        # Viewing as James (server/admin_auth.py): the page draws what James's sign-in draws, never the admin panel.
        return {"$axf": "hub-front-door@1", "signedIn": True, "as": "hub", "user": "", "viewing": True,
                "firstLogin": first_login(), "passwordMin": ADMIN_PASSWORD_MIN}
    user = "" if admin else hub_user(request)
    out = {"$axf": "hub-front-door@1", "signedIn": admin or bool(user), "as": "admin" if admin else "hub" if user else "",
           "user": ADMIN_USER if admin else user, "firstLogin": first_login(), "passwordMin": ADMIN_PASSWORD_MIN}
    ticket = "" if admin or user else first_ticket(request)
    if ticket:  # admin / admin was typed on the hub's sign-in page: the new password is owed right now
        out.update(mustChange=True, ticket=ticket)
    return out


def front_door_login(request: Request, response: Response, username: str, password: str) -> dict[str, Any]:
    """Brett's admin login when the name and password are its own, else the hub's sign-in. One wrong try counts once."""
    name = (username or "").strip()
    if not name or not password:
        raise GuardError(400, "Type your user name and password.")
    if admin_matches(name, password):
        try:
            out = admin_login(request, response, name, password)  # its own access-log lines, unchanged
        except AdminError as e:
            raise GuardError(e.status, e.message) from None
        return {"as": "admin", **out}
    hub = hub_sign_in(request, name, password)
    if not hub["ok"]:
        if hub["status"] == 401:
            access_log.record("login-failed", name.lower(), False, "front door: wrong user name or password", address(request),
                              request.headers.get("user-agent", ""))
        raise GuardError(hub["status"], hub["message"])
    for line in hub["cookies"]:
        response.headers.append("set-cookie", line)
    _who.pop(_cookie_id(hub["cookie"]), None)
    return {"as": "hub", "signedIn": True, "user": name.lower(), "next": hub["next"]}


# ── 4. the hub's own sign-in page: Brett's admin login from the first page ───────────────────────────────────────────

WALL_USER = ADMIN_USER                   # who the admin login is to the console: a wall *user*, never a wall admin
WALL_PERM = f"console.plugin.{FOLDER}"   # the one thing it holds: this plugin's routes ("userGrantable" in plugin.json)
HUB_BODY_MAX = 512 * 1024
FORM_MAX = 16 * 1024
HOME = "/"                               # where the admin login lands: the page, which draws only the admin panel for it
BUSY = "/auth/login?err=busy"            # the hub's own "sign-ins are slowed down" page
_PASS_BACK = ("content-type", "location", "cache-control")

device_router = APIRouter()


def _hub_answer(status: int, headers: Any, body: bytes) -> Response:
    """The hub's answer to its own form, handed to the browser as it came (its redirect, its cookies, its page)."""
    out = Response(content=body, status_code=status)
    for name in _PASS_BACK:
        if headers.get(name):
            out.headers[name] = headers[name]
    for line in headers.get_all("Set-Cookie") or []:
        out.headers.append("set-cookie", line)
    return out


def _field(form: dict[str, list[str]], name: str) -> str:
    return (form.get(name) or [""])[0]


@device_router.post("/wall/login")
async def post_wall_login(request: Request) -> Response:
    """The hub's sign-in form on James's domain. Brett's admin login signs in here and lands on the admin panel; every
    other name and password is the hub's to judge, and its answer goes back unchanged."""
    raw = await request.body()
    if len(raw) > FORM_MAX:
        return PlainTextResponse("That sign-in form is too large.", status_code=413)
    form = urllib.parse.parse_qs(raw.decode("utf-8", "replace"), keep_blank_values=True)
    name, password = _field(form, "username").strip(), _field(form, "password")
    as_admin = name.lower() == ADMIN_USER
    key = f"front-door|{address(request)}"
    if as_admin:  # the admin name is slowed down and paused here; every other name by the hub itself
        try:
            wait = throttle.check(key)
        except GuardError:
            return RedirectResponse(BUSY, status_code=303)
        if wait:
            await asyncio.sleep(wait)
        if await run_in_threadpool(admin_matches, name, password):
            go = RedirectResponse(HOME, status_code=303)
            try:
                await run_in_threadpool(admin_login, request, go, name, password)  # cookies + its own access-log lines
            except AdminError:
                return RedirectResponse(BUSY, status_code=303)
            throttle.ok(key)
            return go
    try:
        status, headers, body = await run_in_threadpool(_post_hub_login, request, raw, True)
    except ResetError as e:
        return PlainTextResponse(e.message, status_code=e.status)
    except (urllib.error.URLError, OSError) as e:
        return PlainTextResponse(f"The hub didn't answer ({getattr(e, 'reason', e)}). Try again in a minute.", status_code=502)
    if as_admin and not any(HUB_COOKIE_RE.search(v) for v in headers.get_all("Set-Cookie") or []):
        throttle.fail(key)
        access_log.record("login-failed", ADMIN_USER, False, "hub sign-in page: wrong user name or password", address(request),
                          request.headers.get("user-agent", ""))
    return _hub_answer(status, headers, body)


_WALL_ASK = ("cookie", "accept", "user-agent", "x-forwarded-method", "x-forwarded-proto", "x-forwarded-host", "x-forwarded-uri", "x-forwarded-for")
_WALL_ANSWER = ("x-auth-user", "x-auth-role", "x-auth-perms", "x-auth-via", "x-auth-sig", "location", "content-type")
HUB_WALL = "/auth/verify?user_paths=/"   # the hub's own wall question, as the proxy asks it for the pages


def _hub_wall(request: Request) -> Response | None:
    """The hub's own answer to the wall question for this browser (its 200 and signed headers, or its way to the
    sign-in page), passed back as it came. None when the hub can't be asked."""
    try:
        origin = hub_origin(request)
    except ResetError:
        return None
    direct = os.environ.get("AXF_WALL_HUB_DIRECT", "").strip().rstrip("/")
    if direct and not _DIRECT.match(direct):
        return None
    req = urllib.request.Request((direct or origin) + HUB_WALL, method="GET")
    for name in _WALL_ASK:
        if request.headers.get(name):
            req.add_header(name.title(), request.headers[name])
    if direct:
        req.add_header("Host", urllib.parse.urlsplit(origin).netloc)
    try:
        with _opener.open(req, timeout=HUB_TIMEOUT) as r:
            status, headers, body = r.status, r.headers, r.read(HUB_BODY_MAX)
    except urllib.error.HTTPError as e:
        status, headers, body = e.code, e.headers, e.read(HUB_BODY_MAX)
    except (urllib.error.URLError, OSError):
        return None
    if status >= 500:
        return None
    out = Response(content=body, status_code=status)
    for name in _WALL_ANSWER:
        if headers.get(name):
            out.headers[name] = headers[name]
    for line in headers.get_all("Set-Cookie") or []:
        out.headers.append("set-cookie", line)
    return out


def wall_verify(request: Request) -> Response:
    """The proxy's wall question for a browser with the admin cookie (see the compose file). The admin login is let in
    when this browser has no session on this hub; a cookie from another hub (Brett's own, set for every amberxai.com
    name) is not one. A browser that is signed in here keeps the hub's wall: its answer is fetched and passed back."""
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    admin = is_admin(request) or bool(first_ticket(request))
    # the admin path is open only with no session on this hub (asked of the hub: a cookie from another hub is none);
    # viewing as James needs an admin session too, so it rides the same question
    own = wall.trusted() and admin and not hub_session(request)
    view = view_wall(request) if own else None
    if view:  # viewing as James and this request would change something: refused here, before any plugin sees it
        return JSONResponse({"detail": view}, status_code=403, headers={"cache-control": "no-store"})
    if view == "":
        # Viewing as James: let in the way James is (his hub's admin), so every page of his app opens. Reads only: the
        # branch above refused everything else, for this plugin and every other one.
        sig = wall_sign(wall.WALL.secret(), WALL_USER, "admin", "", host, int(time.time()))
        return Response(status_code=200, headers={"X-Auth-User": WALL_USER, "X-Auth-Role": "admin", "X-Auth-Perms": "",
                                                  "X-Auth-Via": "session", "X-Auth-Sig": sig})
    if own:
        sig = wall_sign(wall.WALL.secret(), WALL_USER, "user", WALL_PERM, host, int(time.time()))
        return Response(status_code=200, headers={"X-Auth-User": WALL_USER, "X-Auth-Role": "user", "X-Auth-Perms": WALL_PERM,
                                                  "X-Auth-Via": "session", "X-Auth-Sig": sig})
    back = _hub_wall(request) if request.cookies.get(HUB_COOKIE) else None
    if back is None:
        uri = request.headers.get("x-forwarded-uri") or "/"
        back = RedirectResponse("/auth/login?rd=" + urllib.parse.quote(uri if uri.startswith("/") and not uri.startswith("//") else "/", safe=""),
                                status_code=302)
    if not admin:
        back.delete_cookie(ADMIN_COOKIE, path="/")
        back.delete_cookie(ADMIN_FIRST_COOKIE, path="/")
    return back


@device_router.post("/hello")
async def device_hello() -> JSONResponse:
    """The paired-device hello every plugin with device routes answers. This plugin pairs no device (its device routes
    are the hub's sign-in form and the admin wall, which check the login themselves), so a device token is refused with
    a wire error, never the wall's bare 401."""
    return JSONResponse({"error": {"code": "denied", "message": "no device pairs with this plugin: its sign-in routes check the login themselves"}},
                        status_code=403, headers={"cache-control": "no-store", "pragma": "no-cache"})


@device_router.api_route("/wall/verify", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])
async def any_wall_verify(request: Request) -> Response:
    return await run_in_threadpool(wall_verify, request)


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _http(e: GuardError) -> HTTPException:
    return HTTPException(e.status, e.message, headers={"Retry-After": str(e.retry_after)} if e.retry_after else None)


def _wrong(e: Exception) -> bool:
    return isinstance(e, GuardError) and e.status == 401 and "code" in e.message


@router.post("/landing/admin/login")
async def post_admin_login(request: Request, response: Response, body: LoginIn) -> dict[str, Any]:
    """Brett's admin login behind the throttle. Mounted before server/admin_auth.py's own route, so this one answers;
    the login itself (and its access-log lines) is admin_auth's, unchanged."""
    try:
        return await guarded(request, "admin", lambda: admin_login(request, response, body.username, body.password),
                             lambda e: isinstance(e, AdminError) and e.status == 401)
    except GuardError as e:
        raise _http(e) from None
    except AdminError as e:
        raise HTTPException(e.status, e.message) from None


@router.get("/landing/front-door")
async def get_front_door(request: Request) -> dict[str, Any]:
    return await run_in_threadpool(front_door_status, request)


@router.post("/landing/front-door/login")
async def post_front_door(request: Request, response: Response, body: LoginIn) -> dict[str, Any]:
    """The page's one sign-in box: Brett's admin login or James's hub login, from the same two fields."""
    try:
        return await guarded(request, "front-door", lambda: front_door_login(request, response, body.username, body.password),
                             lambda e: isinstance(e, GuardError) and e.status == 401)
    except GuardError as e:
        raise _http(e) from None


class CodeIn(BaseModel):
    code: str = ""
    username: str = ""


@router.get("/landing/two-step")
async def get_two_step(request: Request) -> dict[str, Any]:
    return await run_in_threadpool(status, request)


@router.post("/landing/two-step/start")
async def post_start(request: Request) -> dict[str, Any]:
    try:
        return await run_in_threadpool(start, request)
    except GuardError as e:
        raise _http(e) from None


async def _coded(request: Request, fn: Callable[[], Any]) -> Any:
    try:
        return await guarded(request, "two-step", fn, _wrong)
    except GuardError as e:
        raise _http(e) from None


@router.post("/landing/two-step/turn-on")
async def post_turn_on(request: Request, response: Response, body: CodeIn) -> dict[str, Any]:
    return await _coded(request, lambda: turn_on(request, response, body.code))


@router.post("/landing/two-step/verify")
async def post_verify(request: Request, response: Response, body: CodeIn) -> dict[str, Any]:
    return await _coded(request, lambda: verify(request, response, body.code))


@router.post("/landing/two-step/turn-off")
async def post_turn_off(request: Request, response: Response, body: CodeIn) -> dict[str, Any]:
    return await _coded(request, lambda: turn_off(request, response, body.code, body.username))
