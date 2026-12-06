"""Public share API: one conversation, read-only, for people who are not signed in.

    GET  /api/share/{token}                          {needsPasscode, thread: {name, isGroup, messageCount, firstAt, lastAt} | null}
    POST /api/share/{token}/unlock      {passcode}   {ok: true, thread}  + the unlock cookie
    GET  /api/share/{token}/messages?before=&after=&around=&limit=
                                                     {messages: [message], hasMoreBefore, hasMoreAfter}
    GET  /api/share/{token}/search?q=&limit=         {messages: [message]}
    GET  /api/share/{token}/media/{attachmentId}     the file, 200 / 206 / 416 (Range)

These are the only routes without ctx.require_admin. Every request resolves the token again
(server.sharing.token_hash -> ctx.store.get_share_by_token_hash -> server.sharing.is_live), so an unknown, revoked or
expired link is a 404 on the very next request. A share with a passcode answers 401 on messages, search and media
until POST /unlock has set the HttpOnly cookie signed by server.sharing.sign_unlock; the cookie is scoped to the
token's own path. Wrong passcodes are limited per token (MAX_ATTEMPTS per ATTEMPT_WINDOW seconds, then 429).

Nothing here leaks beyond the one conversation: no thread id, no thread numbers list, no other threads; senders appear
only on that conversation's messages. Every response, errors included, carries X-Robots-Tag: noindex, nofollow and a
private Cache-Control.

server.sharing and server.media are imported inside the handlers (tests monkeypatch them), so this module loads on
its own.
"""
from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute

from .threads import message_out

DEFAULT_PAGE = 100
DEFAULT_SEARCH = 50
MAX_TOKEN = 200
MAX_PASSCODE = 200
MAX_ATTEMPTS = 10
ATTEMPT_WINDOW = 15 * 60  # seconds
COOKIE = "tt_unlock"
COOKIE_MAX_AGE = 30 * 24 * 3600

ROBOTS = "noindex, nofollow"
CACHE_JSON = "private, no-store"
CACHE_MEDIA = "private, max-age=300"


def _stamp(response: Response, cache: str = CACHE_JSON) -> Response:
    response.headers["X-Robots-Tag"] = ROBOTS
    if "cache-control" not in response.headers:
        response.headers["Cache-Control"] = cache
    return response


class PublicRoute(APIRoute):
    """Puts the noindex and private-cache headers on every answer of this router, errors included."""

    def get_route_handler(self) -> Callable:
        handler = super().get_route_handler()

        async def wrapped(request: Request) -> Response:
            try:
                response = await handler(request)
            except HTTPException as e:
                response = JSONResponse({"detail": e.detail}, status_code=e.status_code, headers=e.headers)
            except RequestValidationError as e:
                response = JSONResponse({"detail": jsonable_errors(e)}, status_code=422)
            return _stamp(response)

        return wrapped


def jsonable_errors(e: RequestValidationError) -> list:
    from fastapi.encoders import jsonable_encoder

    return jsonable_encoder(e.errors())


def _not_found(what: str = "share link not found") -> HTTPException:
    return HTTPException(status_code=404, detail=what)


def _ms(value: Any) -> Optional[int]:
    return None if value is None else int(value)


def public_thread_out(t: dict) -> dict:
    """The thread as a visitor sees it: a name and counts, never the id, numbers or share details."""
    return {
        "name": t.get("display_name") or t.get("custom_name") or t.get("name") or "",
        "isGroup": bool(t.get("is_group")),
        "messageCount": int(t.get("message_count") or 0),
        "firstAt": _ms(t.get("first_at")),
        "lastAt": _ms(t.get("last_at")),
    }


def _sibling(name: str) -> Any:
    """server.<name>, looked up in sys.modules on every call so a test's stand-in is always the one used."""
    import importlib

    return importlib.import_module(f"{(__package__ or 'server.routers').rsplit('.', 1)[0]}.{name}")


def _sharing() -> Any:
    return _sibling("sharing")


def _share_secret(sharing: Any, config: Any) -> str:
    for name in ("share_secret", "get_secret", "secret"):
        fn = getattr(sharing, name, None)
        if callable(fn):
            value = fn()
            if value:
                return value
    value = getattr(config, "share_secret", None) or os.environ.get("TT_SHARE_SECRET")
    if not value:
        # Without a secret an unlock cookie could not be trusted: passcode shares stay locked.
        raise HTTPException(status_code=503, detail="share links with a passcode are not configured")
    return value


def _is_live(sharing: Any, share: dict) -> bool:
    if share.get("live") is False:  # the store already knows it is revoked or expired
        return False
    try:
        return bool(sharing.is_live(share))
    except TypeError:
        return bool(sharing.is_live(share, datetime.now(timezone.utc)))


class AttemptLimiter:
    """Failed passcode attempts per token hash, in memory: MAX_ATTEMPTS in ATTEMPT_WINDOW seconds, then 429."""

    def __init__(self, max_attempts: int = MAX_ATTEMPTS, window: float = ATTEMPT_WINDOW,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.max_attempts = max_attempts
        self.window = window
        self.clock = clock
        self._fails: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _recent(self, key: str, now: float) -> list[float]:
        fails = [t for t in self._fails.get(key, []) if now - t < self.window]
        if fails:
            self._fails[key] = fails
        else:
            self._fails.pop(key, None)
        return fails

    def retry_after(self, key: str) -> int:
        """Seconds until another attempt is allowed, 0 when one is allowed now."""
        with self._lock:
            now = self.clock()
            fails = self._recent(key, now)
            if len(fails) < self.max_attempts:
                return 0
            return max(1, int(fails[0] + self.window - now + 0.999))

    def fail(self, key: str) -> None:
        with self._lock:
            now = self.clock()
            self._recent(key, now)
            self._fails.setdefault(key, []).append(now)

    def clear(self, key: str) -> None:
        with self._lock:
            self._fails.pop(key, None)


def build_router(ctx: Any, limiter: Optional[AttemptLimiter] = None) -> APIRouter:
    r = APIRouter(prefix="/api/share", tags=["share"], route_class=PublicRoute)
    attempts = limiter or AttemptLimiter()

    def resolve(token: str) -> tuple[Any, str, dict]:
        """(sharing module, token hash, live share) or 404."""
        sharing = _sharing()
        if not token or len(token) > MAX_TOKEN:
            raise _not_found()
        h = sharing.token_hash(token)
        share = ctx.store.get_share_by_token_hash(h)
        if not share or not _is_live(sharing, share):
            raise _not_found()
        return sharing, h, share

    def unlocked(sharing: Any, h: str, share: dict, request: Request) -> bool:
        if not share.get("passcode_hash") and not share.get("has_passcode"):
            return True
        value = request.cookies.get(COOKIE)
        if not value:
            return False
        secret = _share_secret(sharing, ctx.config)
        verify = getattr(sharing, "verify_unlock", None)
        if callable(verify):
            return bool(verify(value, h, secret))
        import hmac

        return hmac.compare_digest(str(value), str(sharing.sign_unlock(h, secret)))

    def thread_of(share: dict) -> dict:
        t = ctx.store.get_thread(share.get("thread_id"))
        if t is None:  # the thread was deleted: the link is dead
            raise _not_found()
        return t

    def open_share(token: str, request: Request) -> tuple[Any, str, dict]:
        """A live share whose content the caller may see (401 while a passcode is still needed)."""
        sharing, h, share = resolve(token)
        if not unlocked(sharing, h, share, request):
            raise HTTPException(status_code=401, detail="passcode required")
        return sharing, h, share

    @r.get("/{token}")
    def get_share(token: str, request: Request) -> dict:
        sharing, h, share = resolve(token)
        if not unlocked(sharing, h, share, request):
            return {"needsPasscode": True, "thread": None}
        return {"needsPasscode": False, "thread": public_thread_out(thread_of(share))}

    @r.post("/{token}/unlock")
    def unlock(token: str, payload: Any = Body(None)) -> Response:
        sharing, h, share = resolve(token)
        if not share.get("passcode_hash"):
            return JSONResponse({"ok": True, "thread": public_thread_out(thread_of(share))})
        wait = attempts.retry_after(h)
        if wait:
            raise HTTPException(status_code=429, detail="too many attempts, try again later",
                                headers={"Retry-After": str(wait)})
        passcode = payload.get("passcode") if isinstance(payload, dict) else None
        if not isinstance(passcode, str) or not passcode or len(passcode) > MAX_PASSCODE \
                or not sharing.check_passcode(passcode, share["passcode_hash"]):
            attempts.fail(h)
            raise HTTPException(status_code=403, detail="wrong passcode")
        attempts.clear(h)
        secret = _share_secret(sharing, ctx.config)
        response = JSONResponse({"ok": True, "thread": public_thread_out(thread_of(share))})
        response.set_cookie(
            COOKIE, sharing.sign_unlock(h, secret), max_age=COOKIE_MAX_AGE, path=f"/api/share/{token}",
            httponly=True, secure=True, samesite="lax",
        )
        return response

    @r.get("/{token}/messages")
    def list_messages(
        token: str,
        request: Request,
        before: Optional[int] = Query(None),
        after: Optional[int] = Query(None),
        around: Optional[int] = Query(None),
        limit: int = Query(DEFAULT_PAGE, ge=1, le=500),
    ) -> dict:
        if sum(v is not None for v in (before, after, around)) > 1:
            raise HTTPException(status_code=422, detail="use only one of before, after, around")
        _, _, share = open_share(token, request)
        tid = thread_of(share)["id"]
        page = ctx.store.list_messages(tid, before=before, after=after, around=around, limit=limit) or {}
        return {
            "messages": [message_out(m) for m in page.get("messages") or []],
            "hasMoreBefore": bool(page.get("has_more_before")),
            "hasMoreAfter": bool(page.get("has_more_after")),
        }

    @r.get("/{token}/search")
    def search_messages(
        token: str,
        request: Request,
        q: str = Query("", max_length=200),
        limit: int = Query(DEFAULT_SEARCH, ge=1, le=500),
    ) -> dict:
        _, _, share = open_share(token, request)
        tid = thread_of(share)["id"]
        if not q.strip():
            return {"messages": []}
        rows = ctx.store.search_messages(tid, q.strip(), limit=limit) or []
        return {"messages": [message_out(m) for m in rows]}

    @r.get("/{token}/media/{attachment_id}")
    def media(token: str, attachment_id: str, request: Request) -> Response:
        _, _, share = open_share(token, request)
        try:
            aid = int(attachment_id)
        except ValueError:
            raise _not_found("attachment not found") from None
        a = ctx.store.get_attachment(aid) if aid > 0 else None
        # An attachment of another thread is reported exactly like a missing one.
        if a is None or str(a.get("thread_id")) != str(share.get("thread_id")) or not a.get("path"):
            raise _not_found("attachment not found")
        media_mod = _sibling("media")
        try:
            served = media_mod.open_range(ctx.config.data_dir, a["path"], request.headers.get("range"))
        except (media_mod.MediaPathError, FileNotFoundError):
            raise _not_found("attachment not found") from None
        return _stamp(served.response(), CACHE_MEDIA)

    return r
