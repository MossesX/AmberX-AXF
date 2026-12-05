"""Feed and posts API for X Gallery (xgallery@1).

Routes
  GET    /api/feed?cursor=&limit=   the public feed, newest first; each post with its public media, like count and
                                    comment count. The same answer for the owner (it is what visitors see)
  GET    /api/posts?cursor=&limit=  visitor: as the feed. Owner: every post, hidden ones flagged
  POST   /api/posts                 owner; { text?, mediaIds? } -> 201 xg-post@1. Text, media or both
  GET    /api/posts/{id}            one post; a hidden post is 404 for a visitor
  PATCH  /api/posts/{id}            owner; { text?, mediaIds? } (mediaIds replaces the list and its order)
  DELETE /api/posts/{id}            owner; -> 204. The media stays; the post's likes and comments go with it

Visibility (the private rule): a media item held only by private albums is private. The feed leaves a post's private
media out, and a post left with no public media and no text is not listed (for the owner it reads `hidden:
"private_media"`). Media still processing or failed is left out the same way. A post may not be created with, or
edited to add, private media (`409 private_media`) or media that is not ready (`409 not_ready`).

Storage, through `..store`: `xg_posts` (`<postId>`), `xg_post_media` (`<postId>/<mediaId>`, ordered by position).
Read only: `xg_media`, `xg_albums`, `xg_album_items` (visibility), `xg_likes` (`post/<postId>/<visitorKey>`) and
`xg_comments` (`post/<postId>/<commentId>`) for the counts. Counts are computed from those rows, never cached.
"""
from __future__ import annotations

import base64
import binascii
import json
import re
import secrets
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response

from .. import store
from ..deps import current_owner, require_owner

try:  # the visitor id behind `likes.mine`; a scaffold without it simply reads mine = false for visitors
    from ..deps import current_visitor
except ImportError:  # pragma: no cover
    def current_visitor(request: Request) -> Optional[str]:
        return None

router = APIRouter(tags=["feed"])

POSTS_TABLE = "xg_posts"
POST_MEDIA_TABLE = "xg_post_media"
MEDIA_TABLE = "xg_media"
ALBUMS_TABLE = "xg_albums"
ITEMS_TABLE = "xg_album_items"
LIKES_TABLE = "xg_likes"
COMMENTS_TABLE = "xg_comments"

TARGET = "post"
OWNER_KEY = "owner"
TEXT_MAX = 5000
MEDIA_MAX = 20
PAGE_DEFAULT = 30
PAGE_MAX = 100
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
READY = (None, "", "ready")


# --------------------------------------------------------------------------- helpers


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _error(status: int, code: str, message: str, **more: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **more})


def _not_found() -> HTTPException:
    return _error(404, "not_found", "Not found")


def _check_id(value: str) -> str:
    if not ID_RE.match(value or ""):
        raise _not_found()
    return value


def _get(name: str, row_id: str) -> Optional[dict]:
    row = store.table(name).get(row_id)
    return row if isinstance(row, dict) else None


def _list(name: str, prefix: str = "") -> list[dict]:
    t = store.table(name)
    rows = t.list(prefix) if prefix else t.list()
    return [r for r in rows or [] if isinstance(r, dict)]


def _put(name: str, row_id: str, row: dict) -> None:
    store.table(name).put(row_id, row)


def _delete(name: str, row_id: str) -> None:
    store.table(name).delete(row_id)


def _published(post: dict) -> str:
    return str(post.get("published_at") or post.get("created_at") or "")


def _order_key(post: dict) -> tuple[str, str]:
    return _published(post), str(post.get("id") or "")


# --------------------------------------------------------------------------- visibility


class Visibility:
    """One read of the album tables per request: which media ids are held only by private albums."""

    def __init__(self) -> None:
        private = {str(a.get("id")): bool(a.get("private")) for a in _list(ALBUMS_TABLE) if a.get("id") is not None}
        holders: dict[str, set[str]] = {}
        for item in _list(ITEMS_TABLE):
            mid, aid = item.get("media_id"), item.get("album_id")
            if mid is not None and aid is not None and str(aid) in private:
                holders.setdefault(str(mid), set()).add(str(aid))
        self._private_only = {mid for mid, held in holders.items() if held and all(private[a] for a in held)}

    def private(self, media_id: str) -> bool:
        return media_id in self._private_only


def _post_media_rows(post_id: str) -> list[dict]:
    rows = [r for r in _list(POST_MEDIA_TABLE, f"{post_id}/") if str(r.get("post_id")) == post_id and r.get("media_id")]
    return sorted(rows, key=lambda r: (r.get("position") if isinstance(r.get("position"), int) else 0, str(r.get("media_id"))))


def _media_view(row: dict, owner: Any, private: bool) -> dict:
    mid = row["id"]
    out = {
        "$axf": "xg-media@1",
        "id": mid,
        "kind": row.get("kind"),
        "contentType": row.get("content_type") or row.get("contentType"),
        "width": row.get("width"),
        "height": row.get("height"),
        "duration": row.get("duration"),
        "caption": row.get("caption") or "",
        "createdAt": row.get("created_at") or row.get("createdAt"),
        "url": f"/api/media/{mid}/file",
        "thumbUrl": f"/api/media/{mid}/thumb" if row.get("thumb") else None,
    }
    if owner:
        out["private"] = private
        out["status"] = row.get("status") or "ready"
        out["size"] = row.get("size")
        out["filename"] = row.get("filename")
    return out


class Resolved:
    """A post with its media sorted into what the public sees and what it does not."""

    def __init__(self, post: dict, vis: Visibility):
        self.post = post
        self.public: list[dict] = []
        self.all: list[tuple[dict, bool]] = []  # (media row, private) in post order, for the owner
        self.private_count = 0
        for link in _post_media_rows(post["id"]):
            media = _get(MEDIA_TABLE, str(link["media_id"]))
            if not media:
                continue  # deleted media; its link row is the media route's to clean up
            private = vis.private(media["id"])
            self.all.append((media, private))
            if private:
                self.private_count += 1
            elif media.get("status") in READY:
                self.public.append(media)

    @property
    def text(self) -> str:
        return str(self.post.get("text") or "")

    @property
    def listed(self) -> bool:
        """In the public feed: it still has public media or text."""
        return bool(self.public) or bool(self.text.strip())

    @property
    def hidden(self) -> str:
        if self.listed:
            return ""
        return "private_media" if self.private_count else "no_media"


def _likes(post_id: str, request: Request, owner: Any) -> dict:
    who = {k.rsplit("/", 1)[-1] for k in store.table(LIKES_TABLE).ids(f"{TARGET}/{post_id}/")}
    me = OWNER_KEY if owner else current_visitor(request)
    return {"count": len(who), "mine": bool(me) and me in who}


def _comment_count(post_id: str) -> int:
    return sum(1 for c in _list(COMMENTS_TABLE, f"{TARGET}/{post_id}/") if not c.get("hidden"))


def _post_view(r: Resolved, request: Request, owner: Any) -> dict:
    post = r.post
    out = {
        "$axf": "xg-post@1",
        "id": post["id"],
        "kind": post.get("kind") or "post",
        "text": r.text,
        "media": [_media_view(m, owner, p) for m, p in r.all] if owner else [_media_view(m, None, False) for m in r.public],
        "publishedAt": _published(post),
        "createdAt": post.get("created_at"),
        "updatedAt": post.get("updated_at") or post.get("created_at"),
        "likes": _likes(post["id"], request, owner),
        "commentCount": _comment_count(post["id"]),
    }
    if owner:
        out["hidden"] = r.hidden
    return out


# --------------------------------------------------------------------------- input


def _encode_cursor(key: tuple[str, str]) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(key), separators=(",", ":")).encode()).decode().rstrip("=")


def _decode_cursor(cursor: Optional[str]) -> Optional[tuple[str, str]]:
    if not cursor:
        return None
    try:
        key = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise _error(400, "bad_cursor", "Unknown cursor")
    if not isinstance(key, list) or len(key) != 2 or not all(isinstance(k, str) for k in key):
        raise _error(400, "bad_cursor", "Unknown cursor")
    return key[0], key[1]


def _limit(raw: Optional[str]) -> int:
    if raw in (None, ""):
        return PAGE_DEFAULT
    try:
        n = int(raw)
    except ValueError:
        raise _error(400, "invalid", "limit must be a number", field="limit")
    return max(1, min(PAGE_MAX, n))


def _body(body: Any) -> dict:
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    return body


def _text(body: dict) -> Optional[str]:
    if "text" not in body or body["text"] is None:
        return None
    value = body["text"]
    if not isinstance(value, str):
        raise _error(400, "invalid", "text must be text", field="text")
    value = value.strip()
    if len(value) > TEXT_MAX:
        raise _error(400, "invalid", f"text is at most {TEXT_MAX} characters", field="text")
    return value


def _media_ids(body: dict) -> Optional[list[str]]:
    ids = body.get("mediaIds", body.get("media_ids"))
    if ids is None:
        return None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise _error(400, "invalid", "mediaIds must be a list of media ids", field="mediaIds")
    bad = [i for i in ids if not ID_RE.match(i)]
    if bad:
        raise _error(400, "invalid", "Not a media id", field="mediaIds", ids=bad[:10])
    ids = list(dict.fromkeys(ids))  # de-duplicated, first wins
    if len(ids) > MEDIA_MAX:
        raise _error(422, "limit_reached", f"A post holds at most {MEDIA_MAX} photos and videos", field="mediaIds")
    return ids


def _check_attachable(ids: list[str], already: set[str]) -> None:
    """Every id names ready, non-private media. Media already on the post may stay even if it turned private since."""
    vis = Visibility()
    missing, not_ready, private = [], [], []
    for mid in ids:
        media = _get(MEDIA_TABLE, mid)
        if not media:
            missing.append(mid)
        elif mid in already:
            continue
        elif media.get("status") not in READY:
            not_ready.append(mid)
        elif vis.private(mid):
            private.append(mid)
    if missing:
        raise _error(400, "invalid", "Unknown media", field="mediaIds", ids=missing[:10])
    if private:
        raise _error(409, "private_media", "A post cannot show media from a private album", field="mediaIds", ids=private[:10])
    if not_ready:
        raise _error(409, "not_ready", "That media is still processing", field="mediaIds", ids=not_ready[:10])


def _write_media(post_id: str, ids: list[str]) -> None:
    """Make the post's media exactly `ids`, in that order."""
    current = {str(r["media_id"]) for r in _post_media_rows(post_id)}
    for mid in current - set(ids):
        _delete(POST_MEDIA_TABLE, f"{post_id}/{mid}")
    for position, mid in enumerate(ids):
        _put(POST_MEDIA_TABLE, f"{post_id}/{mid}", {"post_id": post_id, "media_id": mid, "position": position})


def _load_post(post_id: str) -> dict:
    post = _get(POSTS_TABLE, _check_id(post_id))
    if not post:
        raise _not_found()
    return post


def _page(request: Request, owner: Any, every: bool) -> dict:
    """One page of posts, newest first. `every` (owner only) includes posts the public does not see."""
    q = request.query_params
    after = _decode_cursor(q.get("cursor") or q.get("after"))
    limit = _limit(q.get("limit"))
    posts = sorted((p for p in _list(POSTS_TABLE) if p.get("id")), key=_order_key, reverse=True)
    if after is not None:
        posts = [p for p in posts if _order_key(p) < after]
    vis = Visibility()
    items: list[dict] = []
    last: Optional[dict] = None
    more = False
    for post in posts:
        r = Resolved(post, vis)
        if not (every or r.listed):
            continue
        if len(items) == limit:
            more = True
            break
        # The feed is the public view, for the owner too; only /api/posts shows the owner everything.
        items.append(_post_view(r, request, owner if every else None))
        last = post
    return {"$axf": "xg-list@1", "items": items, "next": _encode_cursor(_order_key(last)) if more and last else ""}


# --------------------------------------------------------------------------- routes


@router.get("/api/feed")
def feed(request: Request):
    return _page(request, None, False)


@router.get("/api/posts")
def list_posts(request: Request, owner: Any = Depends(current_owner)):
    return _page(request, owner, bool(owner))


@router.post("/api/posts", status_code=201)
def create_post(request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    body = _body(body)
    text = _text(body) or ""
    ids = _media_ids(body) or []
    if not text and not ids:
        raise _error(400, "invalid", "A post needs text, photos or videos", field="text")
    _check_attachable(ids, set())
    now = _now()
    post_id = "p_" + secrets.token_urlsafe(12)
    post = {"id": post_id, "kind": "post", "text": text, "published_at": now, "created_at": now, "updated_at": now}
    _write_media(post_id, ids)
    _put(POSTS_TABLE, post_id, post)  # the post row last: a half-written post never shows in the feed
    return _post_view(Resolved(post, Visibility()), request, owner)


@router.get("/api/posts/{post_id}")
def get_post(post_id: str, request: Request, owner: Any = Depends(current_owner)):
    r = Resolved(_load_post(post_id), Visibility())
    if not owner and not r.listed:
        raise _not_found()
    return _post_view(r, request, owner)


@router.patch("/api/posts/{post_id}")
def update_post(post_id: str, request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    post = _load_post(post_id)
    body = _body(body)
    text = _text(body)
    ids = _media_ids(body)
    current = [str(r["media_id"]) for r in _post_media_rows(post_id)]
    new_text = (post.get("text") or "") if text is None else text
    new_ids = current if ids is None else ids
    if not new_text and not new_ids:
        raise _error(400, "invalid", "A post needs text, photos or videos", field="text")
    if ids is not None:
        _check_attachable(ids, set(current))
        _write_media(post_id, ids)
    post["text"] = new_text
    post["updated_at"] = _now()
    _put(POSTS_TABLE, post_id, post)
    return _post_view(Resolved(post, Visibility()), request, owner)


@router.delete("/api/posts/{post_id}", status_code=204)
def delete_post(post_id: str, owner: Any = Depends(require_owner)):
    _load_post(post_id)
    _delete(POSTS_TABLE, post_id)  # first: from here on the post is gone even if a cleanup below fails
    for r in _post_media_rows(post_id):
        _delete(POST_MEDIA_TABLE, f"{post_id}/{r['media_id']}")
    for name in (LIKES_TABLE, COMMENTS_TABLE):
        t = store.table(name)
        for key in t.ids(f"{TARGET}/{post_id}/"):
            t.delete(key)
    return Response(status_code=204)
