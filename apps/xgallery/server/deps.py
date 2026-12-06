"""Request dependencies: who is asking.

Two signed cookies, both HMAC-SHA256 with XGALLERY_SECRET (environment only):

- the owner session (`xg_session`): set by the login route with `start_owner_session`, read by `current_owner` /
  `require_owner`. The gallery has one owner; nobody else posts.
- the visitor id (`xg_visitor`): an anonymous id issued on first use by the `visitor_id` dependency, so likes and
  comments can be tied to one browser without an account.

    from ..deps import require_owner, visitor_id

    @router.post("/api/albums")
    def create(owner: str = Depends(require_owner)): ...

    @router.post("/api/media/{id}/like")
    def like(id: str, visitor: str = Depends(visitor_id)): ...
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time

from fastapi import HTTPException, Request, Response

SESSION_COOKIE = "xg_session"
VISITOR_COOKIE = "xg_visitor"
SESSION_TTL = 30 * 24 * 3600
SESSION_RENEW_AFTER = 24 * 3600
VISITOR_TTL = 2 * 365 * 24 * 3600
OWNER = "owner"
_MIN_SECRET = 16


def _secret() -> bytes:
    s = os.environ.get("XGALLERY_SECRET", "")
    if len(s) < _MIN_SECRET:
        raise HTTPException(503, "XGALLERY_SECRET is not set (or shorter than 16 characters)")
    return s.encode("utf-8")


def secret_configured() -> bool:
    return len(os.environ.get("XGALLERY_SECRET", "")) >= _MIN_SECRET


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(kind: str, payload: dict, ttl: int) -> str:
    """`<payload>.<mac>`: the payload (JSON, base64url) carries its kind and expiry; the kind is part of what is signed,
    so a visitor token can never pass as a session."""
    body = _b64(json.dumps({**payload, "k": kind, "exp": int(time.time()) + ttl}, separators=(",", ":")).encode("utf-8"))
    return f"{body}.{_b64(hmac.new(_secret(), body.encode('ascii'), hashlib.sha256).digest())}"


def verify(kind: str, token: str | None) -> dict | None:
    """The payload of a token of this kind that is intact and not expired, else None."""
    if not token or token.count(".") != 1:
        return None
    body, mac = token.split(".")
    try:
        if not hmac.compare_digest(_unb64(mac), hmac.new(_secret(), body.encode("ascii"), hashlib.sha256).digest()):
            return None
        payload = json.loads(_unb64(body))
    except (ValueError, UnicodeError):
        return None
    if not isinstance(payload, dict) or payload.get("k") != kind or not isinstance(payload.get("exp"), int) or payload["exp"] < time.time():
        return None
    return payload


def _set_cookie(request: Request, response: Response, name: str, value: str, max_age: int) -> None:
    # Secure whenever the browser reached us over https (directly or through the proxy); plain http only in local runs.
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"
    response.set_cookie(name, value, max_age=max_age, httponly=True, samesite="lax", secure=secure, path="/")


def start_owner_session(request: Request, response: Response) -> None:
    """Sign the owner in on this response (the login route calls this after it has checked the credentials)."""
    _set_cookie(request, response, SESSION_COOKIE, sign("session", {"sub": OWNER}, SESSION_TTL), SESSION_TTL)


def end_owner_session(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")


def current_owner(request: Request, response: Response = None) -> str | None:
    """The owner's id when the request carries a valid owner session, else None. Never raises for a visitor.
    A session used a day or more after it was issued is renewed for another 30 days on the response."""
    if not request.cookies.get(SESSION_COOKIE):
        return None
    payload = verify("session", request.cookies.get(SESSION_COOKIE))
    if not payload or payload.get("sub") != OWNER:
        return None
    if response is not None and payload["exp"] - time.time() < SESSION_TTL - SESSION_RENEW_AFTER:
        start_owner_session(request, response)
    return OWNER


def require_owner(request: Request, response: Response = None) -> str:
    owner = current_owner(request, response)
    if not owner:
        raise HTTPException(401, "Sign in to do this")
    return owner


def current_visitor(request: Request) -> str | None:
    """This browser's visitor id when it already has one, else None. Never sets a cookie: for reads (`mine` flags)."""
    payload = verify("visitor", request.cookies.get(VISITOR_COOKIE))
    return payload["vid"] if payload and isinstance(payload.get("vid"), str) and payload["vid"] else None


def visitor_id(request: Request, response: Response) -> str:
    """This browser's anonymous id. A browser without a valid one gets a new id (128 random bits), set as a signed
    cookie on the response. Depend on it only where a visitor writes (a like, a comment): reading sets no cookie."""
    known = current_visitor(request)
    if known:
        return known
    vid = "v_" + secrets.token_urlsafe(16)
    _set_cookie(request, response, VISITOR_COOKIE, sign("visitor", {"vid": vid}, VISITOR_TTL), VISITOR_TTL)
    return vid
