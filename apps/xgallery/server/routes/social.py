"""Likes and comments for X Gallery (xgallery@1, "Likes and comments").

`{t}` is `media` or `posts` (`post` is accepted as well). The same routes serve both.

Routes
  GET    /api/{t}/{id}/likes                        xg-likes@1 { count, liked, mine }
  PUT    /api/{t}/{id}/likes                        like. Idempotent: one like per visitor. Sets `xg_visitor` if absent
  DELETE /api/{t}/{id}/likes                        unlike. Idempotent
  GET    /api/{t}/{id}/comments?cursor=&limit=      xg-list@1 of xg-comment@1, oldest first. Hidden ones are left out
                                                    (the owner sees them, flagged `hidden: true`)
  POST   /api/{t}/{id}/comments                     { text | body, name?, website? } -> 201 xg-comment@1
  DELETE /api/{t}/{id}/comments/{commentId}         the owner, or the visitor who wrote it -> 204
  PATCH  /api/{t}/{id}/comments/{commentId}         owner; { hidden: bool } -> xg-comment@1 (moderation)
  GET    /api/comments/recent?cursor=&limit=        owner; every comment on every target, newest first

Who may. A target the caller may not see answers 404 (its existence is not revealed): unknown media or post; media
held only by private albums, unless the request carries the owner session or an unlocked share for one of those
albums (`routes/share.py`, `share_allows`); a post with no text and no public media (hidden by private media). A
share for a password album without its unlock cookie answers 401 `locked`. Answers made under a share are sent
`Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.

Comments are plain text. The body is stored exactly as typed apart from control characters and surrounding white
space: markup is never parsed, stripped or escaped here, and clients render it as text. Caps: name 1 to 40 chars
(default `Guest`), body 1 to 2000. `website` is a honeypot: a person never sees the field, so a filled one is a bot;
it is answered as if the comment landed and nothing is stored.

Rate limits, per visitor and per client address, in memory (one server process serves the gallery): 5 comments a
minute and 30 an hour, 60 like changes a minute. Over the limit: 429 `rate_limited` with `retryAfterMs` and a
`Retry-After` header.

Storage, through `..store` (the keys `routes/feed.py` counts from):
  xg_likes      `<target>/<targetId>/<visitorKey>`   { target_type, target_id, visitor_id, created_at }
  xg_comments   `<target>/<targetId>/<commentId>`    { id, target_type, target_id, author, name, text, visitor_id,
                                                       hidden, created_at, ip_hash }
`target` is `media` or `post`; `visitorKey` is the visitor id, or `owner` for the owner's own like.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import importlib
import json
import logging
import math
import os
import re
import secrets
import threading
import time
import unicodedata
from collections import deque
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .. import store
from ..deps import current_owner, require_owner

try:
    from ..deps import current_visitor, visitor_id
except ImportError:  # pragma: no cover - the scaffold always has them
    current_visitor = visitor_id = None  # type: ignore[assignment]

log = logging.getLogger("xgallery.social")

router = APIRouter(tags=["social"])

LIKES_TABLE = "xg_likes"
COMMENTS_TABLE = "xg_comments"
MEDIA_TABLE = "xg_media"
POSTS_TABLE = "xg_posts"
POST_MEDIA_TABLE = "xg_post_media"
ALBUMS_TABLE = "xg_albums"
ITEMS_TABLE = "xg_album_items"

# The path segment -> the stored target type (and the `targetKind` of the frames).
TARGETS = {"media": "media", "posts": "post", "post": "post"}
OWNER_KEY = "owner"
OWNER_NAME_ENV = "XGALLERY_OWNER_NAME"
DEFAULT_OWNER_NAME = "Brett"
DEFAULT_NAME = "Guest"
NAME_MAX = 40
BODY_MAX = 2000
HONEYPOT = "website"
PAGE_DEFAULT = 30
PAGE_MAX = 100
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
COMMENT_ID_RE = re.compile(r"^c_[a-z0-9]{12}$")
READY = (None, "", "ready")
GRANT_HEADERS = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex"}
# Control characters except tab and newline; also the Unicode line / paragraph separators and bidi overrides, which
# can make a comment render as something other than what was typed.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f  ‪-‮⁦-⁩]")
_BLANK_RUN = re.compile(r"\n{3,}")
_SPACES = re.compile(r"\s+")


# --------------------------------------------------------------------------- small helpers


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _error(status: int, code: str, message: str, headers: Optional[dict] = None, **more: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **more}, headers=headers)


def _not_found() -> HTTPException:
    return _error(404, "not_found", "Not found")


def _get(name: str, row_id: str) -> Optional[dict]:
    row = store.table(name).get(row_id)
    return row if isinstance(row, dict) else None


def _list(name: str, prefix: str = "") -> list[dict]:
    t = store.table(name)
    rows = t.list(prefix) if prefix else t.list()
    return [r for r in rows or [] if isinstance(r, dict)]


def _field(row: dict, snake: str, camel: str) -> Any:
    return row.get(snake, row.get(camel))


def _json(payload: Any, status: int = 200, grant: bool = False) -> JSONResponse:
    return JSONResponse(payload, status_code=status, headers=dict(GRANT_HEADERS) if grant else {"Cache-Control": "no-store"})


def _check_origin(request: Request) -> None:
    """Writes must come from this origin (Origin, or Referer when Origin is absent). A request with neither is not a
    browser's cross-site write and passes; cookies are SameSite=Lax as well."""
    source = request.headers.get("origin") or request.headers.get("referer") or ""
    if not source:
        return
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip().lower()
    if urlsplit(source).netloc.lower() != host:
        raise _error(403, "bad_origin", "This request must come from the gallery itself")


def client_address(request: Request) -> str:
    """The hop our own reverse proxy appended to X-Forwarded-For, else the socket peer."""
    last = request.headers.get("x-forwarded-for", "").rsplit(",", 1)[-1].strip()
    if last:
        return last
    return request.client.host if request.client else "unknown"


def _ip_hash(address: str) -> str:
    """A short keyed fingerprint of the address, so the owner can tell repeat senders apart; never the address."""
    salt = os.environ.get("XGALLERY_SECRET", "") or "xgallery"
    return hashlib.sha256(f"{salt}:{address}".encode("utf-8")).hexdigest()[:16]


def _viewer(request: Request) -> Optional[str]:
    return current_visitor(request) if current_visitor else None


# --------------------------------------------------------------------------- may this caller reach the target?


def _share_allows(request: Request, album_id: str) -> bool:
    """routes/share.py's grant check, when that module is present. Its 401 `locked` reaches the client."""
    try:
        share = importlib.import_module(".share", __package__)
    except ImportError:
        return False
    fn = getattr(share, "share_allows", None)
    if fn is None:
        return False
    try:
        return bool(fn(request, album_id))
    except HTTPException:
        raise
    except Exception as exc:
        log.warning("share_allows failed: %s", exc)
        return False


def _private_albums_holding(media_id: str) -> set[str]:
    """The albums that make this media private: every album holding it, when there is at least one and all of them
    are private. Empty when the media is public (in no album, or in at least one public album)."""
    private = {str(a.get("id")): bool(a.get("private")) for a in _list(ALBUMS_TABLE) if a.get("id") is not None}
    held = {str(_field(r, "album_id", "albumId")) for r in _list(ITEMS_TABLE)
            if str(_field(r, "media_id", "mediaId")) == media_id}
    held &= set(private)
    if not held or not all(private[a] for a in held):
        return set()
    return held


def _check_target(request: Request, owner: Any, kind: str, target_id: str) -> bool:
    """Raise 404 unless the caller may see the target. True when access rests on a share (a grant)."""
    if not ID_RE.match(target_id or ""):
        raise _not_found()
    if kind == "media":
        row = _get(MEDIA_TABLE, target_id)
        if not row:
            raise _not_found()
        if owner:
            return False
        if row.get("status") not in READY:
            raise _not_found()
        albums = _private_albums_holding(target_id)
        if not albums:
            return False
        for album_id in sorted(albums):
            if _share_allows(request, album_id):
                return True
        raise _not_found()
    row = _get(POSTS_TABLE, target_id)
    if not row:
        raise _not_found()
    if owner or str(row.get("text") or "").strip():
        return False
    # A post with no text is listed only while it still has public, ready media (routes/feed.py, `Resolved.listed`).
    for link in _list(POST_MEDIA_TABLE, f"{target_id}/"):
        mid = str(_field(link, "media_id", "mediaId") or "")
        media = _get(MEDIA_TABLE, mid) if ID_RE.match(mid) else None
        if media and media.get("status") in READY and not _private_albums_holding(mid):
            return False
    raise _not_found()


def _target(t: str) -> str:
    kind = TARGETS.get(t)
    if not kind:
        raise _not_found()
    return kind


# --------------------------------------------------------------------------- rate limits


class RateLimiter:
    """Sliding windows of events per key. In memory: one server process serves the gallery."""

    MAX_KEYS = 50_000

    def __init__(self, windows: list[tuple[int, float]]):
        self.windows = windows  # (cap, seconds)
        self._lock = threading.Lock()
        self._hits: dict[str, deque] = {}

    def _prune(self, hits: deque, now: float) -> None:
        longest = max(w for _c, w in self.windows)
        while hits and hits[0] <= now - longest:
            hits.popleft()

    def retry_after(self, keys: list[str], now: Optional[float] = None) -> float:
        """Seconds until one more event is allowed for every key; 0 when it is allowed now."""
        now = time.monotonic() if now is None else now
        wait = 0.0
        with self._lock:
            for key in keys:
                hits = self._hits.get(key)
                if not hits:
                    continue
                self._prune(hits, now)
                for cap, window in self.windows:
                    inside = [t for t in hits if t > now - window]
                    if len(inside) >= cap:
                        wait = max(wait, inside[-cap] + window - now)
        return wait

    def hit(self, keys: list[str], now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            if len(self._hits) >= self.MAX_KEYS:
                longest = max(w for _c, w in self.windows)
                for key in [k for k, h in self._hits.items() if not h or h[-1] <= now - longest]:
                    del self._hits[key]
            for key in keys:
                self._hits.setdefault(key, deque()).append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


comment_limiter = RateLimiter([(5, 60.0), (30, 3600.0)])
like_limiter = RateLimiter([(60, 60.0)])


def _limit_keys(request: Request, who: str) -> list[str]:
    return [f"v:{who}", f"a:{client_address(request)}"]


def _take(limiter: RateLimiter, keys: list[str]) -> None:
    wait = limiter.retry_after(keys)
    if wait > 0:
        raise _error(429, "rate_limited", "Too many tries. Wait a moment and try again.",
                     headers={"Retry-After": str(max(1, math.ceil(wait)))}, retryAfterMs=int(math.ceil(wait * 1000)))
    limiter.hit(keys)


# --------------------------------------------------------------------------- likes


def _like_keys(kind: str, target_id: str) -> list[str]:
    t = store.table(LIKES_TABLE)
    prefix = f"{kind}/{target_id}/"
    ids = getattr(t, "ids", None)
    if callable(ids):
        return [k for k in ids(prefix) if k.startswith(prefix)]
    return [f"{prefix}{_field(r, 'visitor_id', 'visitorId')}" for r in _list(LIKES_TABLE, prefix)]


def _likes_view(kind: str, target_id: str, me: Optional[str]) -> dict:
    who = {k.rsplit("/", 1)[-1] for k in _like_keys(kind, target_id)}
    mine = bool(me) and me in who
    return {"$axf": "xg-likes@1", "targetKind": kind, "targetId": target_id, "count": len(who), "liked": mine, "mine": mine}


def _liker(request: Request, response: Response, owner: Any) -> str:
    if owner:
        return OWNER_KEY
    if visitor_id is None:  # pragma: no cover
        raise _error(503, "not_configured", "Visitor ids are not set up on this server")
    return visitor_id(request, response)


def _with_cookies(out: Response, response: Response) -> Response:
    """Carry cookies a dependency set on the injected response (the new `xg_visitor`) over to the answer."""
    for name, value in response.headers.items():
        if name.lower() == "set-cookie":
            out.headers.append("set-cookie", value)
    return out


def get_likes(t: str, target_id: str, request: Request, response: Response, owner: Any = Depends(current_owner)):
    kind = _target(t)
    grant = _check_target(request, owner, kind, target_id)
    return _with_cookies(_json(_likes_view(kind, target_id, OWNER_KEY if owner else _viewer(request)), grant=grant), response)


def _change_like(t: str, target_id: str, request: Request, response: Response, owner: Any, like: bool) -> JSONResponse:
    _check_origin(request)
    kind = _target(t)
    grant = _check_target(request, owner, kind, target_id)
    who = _liker(request, response, owner)
    if not owner:
        _take(like_limiter, _limit_keys(request, who))
    key = f"{kind}/{target_id}/{who}"
    t_ = store.table(LIKES_TABLE)
    if like:
        if not _get(LIKES_TABLE, key):
            t_.put(key, {"target_type": kind, "target_id": target_id, "visitor_id": who, "created_at": _now()})
    else:
        t_.delete(key)
    return _with_cookies(_json(_likes_view(kind, target_id, who), grant=grant), response)


def put_like(t: str, target_id: str, request: Request, response: Response, owner: Any = Depends(current_owner)):
    return _change_like(t, target_id, request, response, owner, True)


def delete_like(t: str, target_id: str, request: Request, response: Response, owner: Any = Depends(current_owner)):
    return _change_like(t, target_id, request, response, owner, False)


# --------------------------------------------------------------------------- comments: input


def _clean_body(raw: Any, field: str) -> str:
    if not isinstance(raw, str):
        raise _error(400, "invalid", "The comment is text", field=field)
    text = unicodedata.normalize("NFC", raw.replace("\r\n", "\n").replace("\r", "\n"))
    text = _BLANK_RUN.sub("\n\n", _CONTROL.sub("", text)).strip()
    if not text:
        raise _error(400, "invalid", "Write something first", field=field)
    if len(text) > BODY_MAX:
        raise _error(400, "invalid", f"A comment is at most {BODY_MAX} characters", field=field)
    return text


def _clean_name(raw: Any) -> str:
    if raw is None:
        return DEFAULT_NAME
    if not isinstance(raw, str):
        raise _error(400, "invalid", "The name is text", field="name")
    name = _SPACES.sub(" ", _CONTROL.sub("", unicodedata.normalize("NFC", raw))).strip()
    if len(name) > NAME_MAX:
        raise _error(400, "invalid", f"A name is at most {NAME_MAX} characters", field="name")
    return name or DEFAULT_NAME


def _object(body: Any) -> dict:
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    return body


def _owner_name() -> str:
    return os.environ.get(OWNER_NAME_ENV, "").strip()[:NAME_MAX] or DEFAULT_OWNER_NAME


def _new_comment_id() -> str:
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    return "c_" + "".join(secrets.choice(alphabet) for _ in range(12))


# --------------------------------------------------------------------------- comments: frames and paging


def _comment_view(row: dict, owner: Any, me: Optional[str]) -> dict:
    who = _field(row, "visitor_id", "visitorId")
    text = str(row.get("text") if row.get("text") is not None else row.get("body") or "")
    out = {
        "$axf": "xg-comment@1",
        "id": row.get("id"),
        "targetKind": _field(row, "target_type", "targetType"),
        "targetId": _field(row, "target_id", "targetId"),
        "author": row.get("author") or ("owner" if who == OWNER_KEY else "visitor"),
        "name": row.get("name") or DEFAULT_NAME,
        "body": text,
        "text": text,
        "createdAt": _field(row, "created_at", "createdAt"),
        "mine": bool(me) and who == me,
    }
    if owner:
        out["hidden"] = bool(row.get("hidden"))
        out["visitorId"] = who
    return out


def _order(row: dict) -> tuple[str, str]:
    return str(_field(row, "created_at", "createdAt") or ""), str(row.get("id") or "")


def _encode_cursor(key: tuple[str, str]) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(key), separators=(",", ":")).encode()).decode().rstrip("=")


def _decode_cursor(cursor: Optional[str]) -> Optional[tuple[str, str]]:
    if not cursor:
        return None
    try:
        key = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise _error(400, "invalid", "Unknown cursor", field="cursor")
    if not isinstance(key, list) or len(key) != 2 or not all(isinstance(k, str) for k in key):
        raise _error(400, "invalid", "Unknown cursor", field="cursor")
    return key[0], key[1]


def _page_limit(raw: Optional[str]) -> int:
    if raw in (None, ""):
        return PAGE_DEFAULT
    try:
        n = int(raw)
    except ValueError:
        raise _error(400, "invalid", "limit must be a number", field="limit")
    return max(1, min(PAGE_MAX, n))


def _page(request: Request, rows: list[dict], newest_first: bool, view) -> dict:
    """One xg-list@1 page of `rows`; `?cursor=` (or `?after=`) is where the last page ended."""
    q = request.query_params
    after = _decode_cursor(q.get("cursor") or q.get("after"))
    limit = _page_limit(q.get("limit"))
    rows = sorted(rows, key=_order, reverse=newest_first)
    if after is not None:
        rows = [r for r in rows if (_order(r) < after if newest_first else _order(r) > after)]
    page = rows[:limit]
    more = len(rows) > limit
    return {"$axf": "xg-list@1", "items": [view(r) for r in page], "next": _encode_cursor(_order(page[-1])) if more and page else ""}


def _load_comment(kind: str, target_id: str, comment_id: str) -> dict:
    if not COMMENT_ID_RE.match(comment_id or ""):
        raise _not_found()
    row = _get(COMMENTS_TABLE, f"{kind}/{target_id}/{comment_id}")
    if not row:
        raise _not_found()
    return row


# --------------------------------------------------------------------------- comments: routes


def list_comments(t: str, target_id: str, request: Request, response: Response, owner: Any = Depends(current_owner)):
    kind = _target(t)
    grant = _check_target(request, owner, kind, target_id)
    rows = [r for r in _list(COMMENTS_TABLE, f"{kind}/{target_id}/") if owner or not r.get("hidden")]
    me = OWNER_KEY if owner else _viewer(request)
    return _with_cookies(_json(_page(request, rows, False, lambda r: _comment_view(r, owner, me)), grant=grant), response)


def post_comment(t: str, target_id: str, request: Request, response: Response, body: Any = Body(None),
                 owner: Any = Depends(current_owner)):
    _check_origin(request)
    kind = _target(t)
    grant = _check_target(request, owner, kind, target_id)
    body = _object(body)
    field = "text" if "text" in body else "body"
    text = _clean_body(body.get(field), field)
    name = _owner_name() if owner else _clean_name(body.get("name"))
    who = _liker(request, response, owner)
    if not owner:
        _take(comment_limiter, _limit_keys(request, who))
    row = {"id": _new_comment_id(), "target_type": kind, "target_id": target_id, "author": "owner" if owner else "visitor",
           "name": name, "text": text, "visitor_id": who, "hidden": False, "created_at": _now(),
           "ip_hash": None if owner else _ip_hash(client_address(request))}
    trap = body.get(HONEYPOT)
    if not owner and trap not in (None, ""):
        log.info("comment honeypot filled on %s/%s; dropped", kind, target_id)
    else:
        store.table(COMMENTS_TABLE).put(f"{kind}/{target_id}/{row['id']}", row)
    return _with_cookies(_json(_comment_view(row, owner, who), status=201, grant=grant), response)


def delete_comment(t: str, target_id: str, comment_id: str, request: Request, response: Response, owner: Any = Depends(current_owner)):
    _check_origin(request)
    kind = _target(t)
    if not owner:
        _check_target(request, owner, kind, target_id)
    row = _load_comment(kind, target_id, comment_id)
    if not owner:
        me = _viewer(request)
        if not me or _field(row, "visitor_id", "visitorId") != me:
            raise _error(403, "forbidden", "Only the person who wrote a comment, or the owner, can delete it")
    store.table(COMMENTS_TABLE).delete(f"{kind}/{target_id}/{comment_id}")
    return _with_cookies(Response(status_code=204), response)


def patch_comment(t: str, target_id: str, comment_id: str, request: Request, response: Response, body: Any = Body(None),
                  owner: Any = Depends(require_owner)):
    _check_origin(request)
    kind = _target(t)
    row = _load_comment(kind, target_id, comment_id)
    body = _object(body)
    if not isinstance(body.get("hidden"), bool):
        raise _error(400, "invalid", "hidden must be true or false", field="hidden")
    if bool(row.get("hidden")) != body["hidden"]:
        row = {**row, "hidden": body["hidden"], "moderated_at": _now()}
        store.table(COMMENTS_TABLE).put(f"{kind}/{target_id}/{comment_id}", row)
    return _with_cookies(_json(_comment_view(row, owner, OWNER_KEY)), response)


@router.get("/api/comments/recent")
def recent_comments(request: Request, response: Response, owner: Any = Depends(require_owner)):
    """Every comment on every target, newest first, hidden ones flagged: the owner's moderation queue."""
    return _with_cookies(_json(_page(request, _list(COMMENTS_TABLE), True, lambda r: _comment_view(r, owner, OWNER_KEY))), response)


_BASE = "/api/{t}/{target_id}"  # `t` is checked against TARGETS in every handler: any other segment is 404
router.add_api_route(f"{_BASE}/likes", get_likes, methods=["GET"])
router.add_api_route(f"{_BASE}/likes", put_like, methods=["PUT"])
router.add_api_route(f"{_BASE}/likes", delete_like, methods=["DELETE"])
router.add_api_route(f"{_BASE}/comments", list_comments, methods=["GET"])
router.add_api_route(f"{_BASE}/comments", post_comment, methods=["POST"])
router.add_api_route(f"{_BASE}/comments/{{comment_id}}", delete_comment, methods=["DELETE"])
router.add_api_route(f"{_BASE}/comments/{{comment_id}}", patch_comment, methods=["PATCH"])
