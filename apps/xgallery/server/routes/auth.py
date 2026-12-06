"""Owner login for X Gallery (xgallery@1: /api/auth/login | logout | me).

There is one account: the owner. The password is never stored here; the server holds only its hash in the
environment (XGALLERY_OWNER_PASSWORD_HASH) and compares in constant time. A good login sets the owner session
cookie (HttpOnly, SameSite=Lax, Secure over https) through `deps`, signed with XGALLERY_SECRET; everything else in the API reads the owner through
`deps.current_owner` / `deps.require_owner`, never through this module.

Hash format (make one with `python -m server.routes.auth` from apps/xgallery, it asks for the password):

    scrypt$<n>$<r>$<p>$<salt b64url>$<hash b64url>
    pbkdf2_sha256$<iterations>$<salt b64url>$<hash b64url>

Rate limit: failed logins are counted per client address and across all clients in a sliding window. Past the cap
the route answers 429 with Retry-After before it looks at the password at all.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import threading
import time
from collections import deque

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

try:
    from ..deps import current_owner, end_owner_session, start_owner_session
except ImportError:  # main.py puts server/ itself on sys.path: `deps` and `routes` are then top-level modules
    from deps import current_owner, end_owner_session, start_owner_session

router = APIRouter(prefix="/api/auth", tags=["auth"])

HASH_ENV = "XGALLERY_OWNER_PASSWORD_HASH"
MAX_PASSWORD_CHARS = 1024

_SCRYPT_N, _SCRYPT_R, _SCRYPT_P, _KEY_LEN = 2**14, 8, 1, 32


# ---------------------------------------------------------------- password hash

def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def hash_password(password: str) -> str:
    """The value to put in XGALLERY_OWNER_PASSWORD_HASH for this password."""
    salt = secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=_KEY_LEN)
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(key)}"


def _derive(password: str, stored: str) -> tuple[bytes, bytes]:
    """(derived key for `password`, expected key) under the scheme `stored` names. Raises ValueError when malformed."""
    parts = stored.split("$")
    if parts[0] == "scrypt" and len(parts) == 6:
        n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
        salt, want = _unb64(parts[4]), _unb64(parts[5])
        return hashlib.scrypt(password.encode(), salt=salt, n=n, r=r, p=p, dklen=len(want), maxmem=2**27), want
    if parts[0] == "pbkdf2_sha256" and len(parts) == 4:
        salt, want = _unb64(parts[2]), _unb64(parts[3])
        return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, int(parts[1]), dklen=len(want)), want
    raise ValueError("unknown password hash scheme")


def verify_password(password: str, stored: str) -> bool:
    """Constant-time check of `password` against a stored hash. A malformed hash matches nothing."""
    try:
        got, want = _derive(password, stored)
    except (ValueError, TypeError):
        return False
    return bool(want) and hmac.compare_digest(got, want)


# ---------------------------------------------------------------- rate limit

def _env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.environ.get(name, "")))
    except ValueError:
        return default


class LoginLimiter:
    """Sliding-window count of failed logins, per client and overall. In memory: one server process owns the login."""

    GLOBAL_FACTOR = 10  # the overall cap, as a multiple of the per-client cap (holds when addresses are rotated)
    MAX_CLIENTS = 10_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_client: dict[str, deque[float]] = {}
        self._all: deque[float] = deque()

    @staticmethod
    def limits() -> tuple[int, int]:
        """(failed tries allowed per client, window in seconds), from the environment."""
        return _env_int("XGALLERY_LOGIN_MAX_ATTEMPTS", 5), _env_int("XGALLERY_LOGIN_WINDOW_SECONDS", 900)

    @staticmethod
    def _trim(hits: deque[float], cutoff: float) -> None:
        while hits and hits[0] <= cutoff:
            hits.popleft()

    def retry_after(self, client: str, now: float | None = None) -> int:
        """Seconds this client has to wait before the next try; 0 when it may try now."""
        cap, window = self.limits()
        now = time.monotonic() if now is None else now
        with self._lock:
            self._trim(self._all, now - window)
            mine = self._by_client.get(client)
            if mine is not None:
                self._trim(mine, now - window)
                if not mine:
                    del self._by_client[client]
                elif len(mine) >= cap:
                    return max(1, int(mine[0] + window - now + 0.999))
            if len(self._all) >= cap * self.GLOBAL_FACTOR:
                return max(1, int(self._all[0] + window - now + 0.999))
        return 0

    def fail(self, client: str, now: float | None = None) -> None:
        _, window = self.limits()
        now = time.monotonic() if now is None else now
        with self._lock:
            if len(self._by_client) >= self.MAX_CLIENTS:
                for key in [k for k, hits in self._by_client.items() if not hits or hits[-1] <= now - window]:
                    del self._by_client[key]
            self._by_client.setdefault(client, deque()).append(now)
            self._all.append(now)

    def clear(self, client: str) -> None:
        with self._lock:
            self._by_client.pop(client, None)

    def reset(self) -> None:
        with self._lock:
            self._by_client.clear()
            self._all.clear()


limiter = LoginLimiter()


def client_address(request: Request) -> str:
    """The caller's address: the hop our own reverse proxy appended to X-Forwarded-For, else the socket peer."""
    forwarded = request.headers.get("x-forwarded-for", "")
    last = forwarded.rsplit(",", 1)[-1].strip()
    if last:
        return last
    return request.client.host if request.client else "unknown"


# ---------------------------------------------------------------- routes

class LoginBody(BaseModel):
    password: str


def _error(status: int, code: str, message: str, headers: dict[str, str] | None = None) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message}, headers=headers)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response) -> dict[str, bool]:
    _no_store(response)
    stored = os.environ.get(HASH_ENV, "").strip()
    if not stored:
        raise _error(503, "owner_not_configured", "Owner login is not set up on this server.")
    client = client_address(request)
    wait = limiter.retry_after(client)
    if wait:
        raise _error(429, "rate_limited", "Too many tries. Wait and try again.", {"Retry-After": str(wait)})
    if len(body.password) > MAX_PASSWORD_CHARS or not verify_password(body.password, stored):
        limiter.fail(client)
        raise _error(401, "bad_password", "Wrong password.")
    limiter.clear(client)
    start_owner_session(request, response)
    return {"owner": True}


@router.post("/logout")
def logout(response: Response) -> dict[str, bool]:
    _no_store(response)
    end_owner_session(response)
    return {"owner": False}


@router.get("/me")
def me(response: Response, owner: object = Depends(current_owner)) -> dict[str, bool]:
    _no_store(response)
    return {"owner": bool(owner)}


if __name__ == "__main__":
    import getpass

    print(hash_password(getpass.getpass("Owner password: ")))
