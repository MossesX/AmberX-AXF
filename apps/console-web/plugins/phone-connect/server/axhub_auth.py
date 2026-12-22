"""Phone Connect signs in through axHub (phone-signin@1): the phone proves itself with its axHub sign-in, never a key.

Until 2.0 a paired phone held a device token the console minted (`tok_…`, kept on the phone between runs). A phone that
signs in through axHub holds nothing of the console's: Brett signs in on axHub's own page, and that sign-in is what the
phone shows the console on every call of the link.

    Authorization: Bearer axs_<deviceId>.<axHub session>        (same routes, same X-AXPP header)

- The console asks axHub who that session is (`GET <hub>/auth/api/session`, the session as the hub's own cookie) and
  lets the call through only when axHub says: signed in, an admin, and the same account that paired this phone.
- Nothing about it is stored anywhere here: no token, no hash, no session. The device record says only *how* it signs
  in (`auth: {kind: "axhub", user, since}`); axHub's answer is remembered in memory for a minute, so the phone's
  once-a-second poll does not ask the hub every time. Signing out on axHub (or an admin switching the account off)
  ends the link within that minute.
- A session axHub does not take answers `denied` with `detail.reason: "signin"` and the hub's sign-in address: the
  phone shows "Sign in" (not "re-pair"). A hub that can't be reached answers `unavailable` (retryable) and ends nothing.
- A phone that signs in this way keeps no data either: `policy()` (sent on the claim and on every hello) tells it that
  its settings, state and history are the console's, on axHub's data store, and that it keeps nothing between runs.

`storage()` says where this plugin's own records are right now (data-store@1: axHub's Postgres once the `phone`
namespace is cut over), for the settings tab and `status`.
"""
from __future__ import annotations

import hashlib
import os
import re
import threading
import time
from typing import Any, Callable

FRAME = "phone-signin@1"
SCHEME = "axhub"
PREFIX = "axs_"
COOKIE = "axhub_session"
MODES = ("either", "axhub")  # either: a device key or the axHub sign-in; axhub: the sign-in only
DEFAULT_MODE = MODES[0]
OK_TTL_S = 60.0       # how long axHub's "yes" stands before it is asked again
REFUSED_TTL_S = 10.0  # a refused session is not asked about again for this long
TIMEOUT_S = 8.0
CACHE_MAX = 64
SESSION_RE = re.compile(r"^[A-Za-z0-9._~%+/=:-]{16,512}$", re.ASCII)
DEVICE_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$", re.ASCII)

Fetch = Callable[[str, str], tuple[int, Any]]  # (hub, session) → (status, JSON or None); raises OSError when unreachable

_lock = threading.Lock()
_seen: dict[str, tuple[dict[str, Any], float]] = {}  # sha256(session) → (verdict, when); memory only, never written


def hub_base() -> str:
    """The hub the console's wall signs in with, https only ('' when it can't be trusted)."""
    hub = (os.environ.get("AXF_WALL_HUB") or "https://axhub.amberxai.com").strip().rstrip("/")
    return hub if re.match(r"^https://[A-Za-z0-9.-]+(:\d{1,5})?$", hub) else ""


def is_bearer(token: Any) -> bool:
    """Is this the axHub sign-in form of the link's bearer (not a device key)?"""
    return isinstance(token, str) and token.startswith(PREFIX)


def parse(token: Any) -> tuple[str, str] | None:
    """`axs_<deviceId>.<session>` → (deviceId, session); None when it is not well formed."""
    if not is_bearer(token):
        return None
    device_id, dot, session = token[len(PREFIX):].partition(".")
    if not dot or not DEVICE_RE.match(device_id) or not SESSION_RE.match(session):
        return None
    return device_id, session


def bearer(device_id: str, session: str) -> str:
    return f"{PREFIX}{device_id}.{session}"


def _http_fetch(hub: str, session: str) -> tuple[int, Any]:
    import httpx
    try:
        with httpx.Client(timeout=TIMEOUT_S, follow_redirects=False) as c:
            r = c.get(f"{hub}/auth/api/session", headers={"Cookie": f"{COOKIE}={session}", "Accept": "application/json"})
    except httpx.HTTPError as e:
        raise OSError(type(e).__name__) from None
    try:
        return r.status_code, r.json()
    except ValueError:
        return r.status_code, None


FETCH: Fetch = _http_fetch  # tests put a stand-in here; nothing else does


def forget() -> None:
    """Drop every remembered answer (tests; and when the sign-in mode changes)."""
    with _lock:
        _seen.clear()


def who(session: str, now_s: float | None = None) -> dict[str, Any]:
    """Ask axHub who this session is: {ok: True, user, admin} · {ok: False, code: "signed_out" | "password" |
    "unreachable" | "no_hub", message}. Only a yes or a plain no is remembered, and only in memory."""
    hub = hub_base()
    if not hub:
        return {"ok": False, "code": "no_hub", "message": "The console has no https axHub address (AXF_WALL_HUB), so a sign-in can't be checked."}
    t = time.monotonic() if now_s is None else now_s
    key = hashlib.sha256(session.encode()).hexdigest()
    with _lock:
        hit = _seen.get(key)
        if hit and t - hit[1] <= (OK_TTL_S if hit[0]["ok"] else REFUSED_TTL_S):
            return dict(hit[0])
    try:
        status, j = FETCH(hub, session)
    except OSError as e:
        return {"ok": False, "code": "unreachable", "message": f"axHub could not be reached ({e}), so the sign-in could not be checked."}
    if status >= 500 or not isinstance(j, dict):
        return {"ok": False, "code": "unreachable", "message": f"axHub answered {status}, so the sign-in could not be checked."}
    user = j.get("user") if isinstance(j.get("user"), dict) else {}
    name = user.get("username") if isinstance(user.get("username"), str) else ""
    if status != 200 or j.get("signedIn") is not True or not name or user.get("disabled") is True:
        v: dict[str, Any] = {"ok": False, "code": "signed_out", "message": "axHub does not know this sign-in (signed out, or it ended). Sign in to axHub again."}
    elif j.get("mustChangePassword") is True:
        v = {"ok": False, "code": "password", "message": "axHub wants a new password for this account first. Sign in to axHub once and set it."}
    else:
        v = {"ok": True, "user": name[:160], "admin": j.get("admin") is True}
    with _lock:
        _seen[key] = (v, t)
        if len(_seen) > CACHE_MAX:
            for k, _ in sorted(_seen.items(), key=lambda kv: kv[1][1])[: len(_seen) - CACHE_MAX]:
                _seen.pop(k, None)
    return dict(v)


def signed(device: Any) -> bool:
    """Does this phone sign in through axHub (no device key)?"""
    a = device.get("auth") if isinstance(device, dict) else None
    return isinstance(a, dict) and a.get("kind") == SCHEME


def sign_in_error(message: str, code: str = "denied", retryable: bool = False) -> dict[str, Any]:
    """The wire error for a sign-in the console does not take: the phone opens axHub's sign-in, it never re-pairs."""
    hub = hub_base()
    return {"code": code, "message": message, "retryable": retryable,
            "detail": {"reason": "signin", "scheme": SCHEME, **({"signInUrl": f"{hub}/auth/login", "hub": hub} if hub else {})}}


def check(device: Any, session: str, now_s: float | None = None) -> dict[str, Any] | None:
    """May this session speak for this phone? None = yes; else the wire error. The phone must be paired, signed in
    through axHub, and the session must be axHub's own word for the admin account that paired it."""
    if not isinstance(device, dict) or device.get("state") != "paired":
        return {"code": "revoked" if isinstance(device, dict) and device.get("state") == "revoked" else "unpaired",
                "message": "This phone is not paired with the console: pair it once with the code the console shows.", "retryable": False,
                "detail": {"reason": "pair"}}
    if not signed(device):
        return sign_in_error("This phone was paired with a device key, not an axHub sign-in: pair it again from the app to sign in through axHub.")
    v = who(session, now_s)
    if not v["ok"]:
        if v["code"] in ("unreachable", "no_hub"):
            return sign_in_error(v["message"], "unavailable", True)
        return sign_in_error(v["message"])
    owner = device.get("owner") if isinstance(device.get("owner"), dict) else {}
    if not v["admin"] or v["user"] != owner.get("who") or v["user"] != device["auth"].get("user"):
        return sign_in_error("This axHub sign-in is not the account that paired this phone. Sign in as that account, or pair the phone again.")
    return None


def claimed(device: dict[str, Any], person: dict[str, Any], at: str) -> dict[str, Any]:
    """A just-claimed phone that signs in through axHub: no key at rest, only how it signs in and as whom."""
    return {**device, "token": None, "auth": {"kind": SCHEME, "user": str(person.get("who") or "")[:160], "since": at}}


def view(device: Any) -> dict[str, Any]:
    """How a phone signs in, for every surface (never a secret: there is none)."""
    if signed(device):
        return {"kind": SCHEME, "user": device["auth"].get("user", ""), "since": device["auth"].get("since", ""), "keeps": []}
    return {"kind": "key" if isinstance(device, dict) and device.get("token") else "none", "user": "", "since": "", "keeps": ["device key"] if isinstance(device, dict) and device.get("token") else []}


def policy(mode: str = DEFAULT_MODE) -> dict[str, Any]:
    """What the phone is told about signing in and keeping things (on the claim and on every hello)."""
    hub = hub_base()
    return {"$axf": FRAME, "scheme": SCHEME, "mode": mode if mode in MODES else DEFAULT_MODE, "hub": hub,
            "signInUrl": f"{hub}/auth/login" if hub else "", "sessionUrl": f"{hub}/auth/api/session" if hub else "", "cookie": COOKIE,
            "bearer": f"{PREFIX}<deviceId>.<{COOKIE}>",
            # the phone keeps nothing between runs: no key, no settings, no history; all of it is the console's, on axHub
            "keeps": [], "settingsFrom": "hello", "store": "axhub"}


def storage() -> dict[str, Any]:
    """Where Phone Connect's own records are right now: axHub's Postgres (data-store@1, namespace cut over) or still the
    console's files on the way there. Read only."""
    try:
        import data_store
        key = data_store.key_for(data_store.plugin("phone-connect").path("settings.json"))
        mode = data_store.mode_of(key) if key else "local"
    except Exception:  # noqa: BLE001 — outside the console there is no data layer to ask
        mode = "local"
    on_hub = mode == "cutover"
    return {"mode": mode, "onAxHub": on_hub, "phoneKeeps": [],
            "message": "Phone Connect's records are in axHub's database." if on_hub
            else "Phone Connect's records go through the console's data store; they are in axHub's database once its `phone` data is cut over (Settings → Plugins → Data store)."}
