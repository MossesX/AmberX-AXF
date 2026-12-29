"""Albums API for X Gallery (xgallery@1).

Routes
  GET    /api/albums?sort=newest|manual       public albums; the owner sees every album, private ones flagged;
                                              manual = the owner's order (PUT /api/albums/order, in library.py)
  POST   /api/albums                          owner; { title, description?, private? } -> 201
  GET    /api/albums/{id}                     one album (grant)
  PATCH  /api/albums/{id}                     owner; { title?, description?, cover? | coverMediaId? }
  DELETE /api/albums/{id}                     owner; the media stays in the library
  GET    /api/albums/{id}/items?kind=&cursor= album items, album order (grant); kind = photo | video | all
  POST   /api/albums/{id}/items               owner; { mediaIds: [...] } adds media
  DELETE /api/albums/{id}/items/{media_id}    owner; removes it from this album only
  PUT    /api/albums/{id}/items/order         owner; { mediaIds: [...] } the full new order

A new album gets its name as its public link name (`link`, see `..linknames` and `routes/links.py`) when that one
is free; the owner sees and edits it through /api/albums/{id}/link.

Visibility: a private album is answered as 404 (never 403, so its existence does not leak) unless the request
carries the owner session or an unlocked share for it. The share check is `share_allows(request, album_id)` in
`.share`, imported lazily: while that module is absent every share check is False.

Storage: rows in the data-store tables `xg_albums` (`<albumId>`) and `xg_album_items` (`<albumId>/<mediaId>`)
through `..store`. Media rows (`xg_media`) are read only, for the item kind and the item view.
"""
from __future__ import annotations

import base64
import binascii
import importlib
import inspect
import json
import logging
import re
import secrets
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response

from .. import store
from ..deps import current_owner, require_owner
from ..linknames import free_link

log = logging.getLogger("xgallery.albums")

router = APIRouter(prefix="/api/albums", tags=["albums"])

ALBUMS_TABLE = "xg_albums"
ITEMS_TABLE = "xg_album_items"
MEDIA_TABLE = "xg_media"
SHARES_TABLE = "xg_shares"

KINDS = ("photo", "video", "all")
PAGE_DEFAULT = 30
PAGE_MAX = 100
ADD_MAX = 200
TITLE_MAX = 120
DESCRIPTION_MAX = 2000
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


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


def _item_id(album_id: str, media_id: str) -> str:
    return f"{album_id}/{media_id}"


def _items(album_id: str) -> list[dict]:
    """The album's item rows in album order (position, then addedAt, then media id)."""
    rows = [r for r in _list(ITEMS_TABLE, f"{album_id}/") if str(r.get("album_id")) == album_id and r.get("media_id")]
    return sorted(rows, key=_item_order)


def _item_order(row: dict) -> tuple[int, str, str]:
    pos = row.get("position")
    return (pos if isinstance(pos, int) else 0, str(row.get("added_at") or ""), str(row.get("media_id")))


def _run(value: Any) -> Any:
    """The value, or the result of awaiting it when a helper is async (sync routes run in a worker thread)."""
    if not inspect.isawaitable(value):
        return value
    import anyio.from_thread

    async def wait():
        return await value

    return anyio.from_thread.run(wait)


def share_allows(request: Request, album_id: str) -> bool:
    """True when the request carries an unlocked share for this album. A missing `.share` module is False."""
    try:
        share = importlib.import_module(".share", __package__)
    except ImportError:
        return False
    fn = getattr(share, "share_allows", None)
    if fn is None:
        return False
    try:
        return bool(_run(fn(request, album_id)))
    except HTTPException:
        raise
    except Exception as exc:  # a broken share check never opens an album
        log.warning("share_allows failed for %s: %s", album_id, exc)
        return False


def _load_album(album_id: str) -> dict:
    row = _get(ALBUMS_TABLE, _check_id(album_id))
    if not row:
        raise _not_found()
    return row


def _load_visible(request: Request, owner: Any, album_id: str) -> tuple[dict, bool]:
    """(album, under_grant). A private album answers 404 unless owner or share."""
    album = _load_album(album_id)
    if not album.get("private") or owner:
        return album, False
    if share_allows(request, album_id):
        return album, True
    raise _not_found()


def _media_view(row: dict, owner: Any, share: str = "") -> dict:
    mid = row["id"]
    suffix = f"?share={quote(share, safe='')}" if share else ""
    out = {
        "id": mid,
        "kind": row.get("kind"),
        "contentType": row.get("content_type") or row.get("contentType"),
        "width": row.get("width"),
        "height": row.get("height"),
        "duration": row.get("duration"),
        "caption": row.get("caption") or "",
        "createdAt": row.get("created_at") or row.get("createdAt"),
        "url": f"/api/media/{mid}/file{suffix}",
        "thumbUrl": f"/api/media/{mid}/thumb{suffix}" if row.get("thumb") else None,
    }
    if owner:
        out["size"] = row.get("size")
        out["filename"] = row.get("filename")
        out["favorite"] = bool(row.get("favorite_at"))
    return out


def _visible_media(row: Optional[dict], owner: Any) -> bool:
    return bool(row) and (bool(owner) or row.get("status") in (None, "", "ready"))


def _album_view(album: dict, items: list[dict], owner: Any, share: str = "") -> dict:
    photos = sum(1 for i in items if i.get("kind") == "photo")
    videos = sum(1 for i in items if i.get("kind") == "video")
    cover = None
    held = {str(i.get("media_id")) for i in items}
    cover_id = album.get("cover_media_id")
    candidates = ([cover_id] if cover_id in held else []) + [str(i.get("media_id")) for i in items]
    for mid in candidates[:5]:  # first readable one; a few misses at most
        m = _get(MEDIA_TABLE, mid)
        if _visible_media(m, owner):
            cover = _media_view(m, owner, share)
            break
    out = {
        "$axf": "xg-album@1",
        "id": album["id"],
        "title": album.get("title") or "",
        "description": album.get("description") or "",
        "cover": cover,
        "coverMediaId": cover_id if cover_id in held else None,
        "photoCount": photos,
        "videoCount": videos,
        "createdAt": album.get("created_at"),
        "updatedAt": album.get("updated_at"),
    }
    if owner:
        out["private"] = bool(album.get("private"))
        out["hasPassword"] = bool(album.get("password_hash") or album.get("passwordHash"))
        out["favorite"] = bool(album.get("favorite_at"))
        out["sortOrder"] = album.get("sort_order") if isinstance(album.get("sort_order"), int) else None
        out["link"] = album.get("link") or None  # the public link name (routes/links.py); live only while public
    return out


def _manual_order(albums: list[dict]) -> list[dict]:
    """The owner's order (PUT /api/albums/order): albums made since the last reorder first, newest first, then the
    ordered ones by their place."""
    placed = [a for a in albums if isinstance(a.get("sort_order"), int)]
    fresh = [a for a in albums if not isinstance(a.get("sort_order"), int)]
    fresh.sort(key=lambda a: (str(a.get("created_at") or ""), str(a.get("id"))), reverse=True)
    placed.sort(key=lambda a: (a["sort_order"], str(a.get("id"))))
    return fresh + placed


def _body_ids(body: Any) -> list[str]:
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object", field="mediaIds")
    ids = body.get("mediaIds", body.get("media_ids"))
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise _error(400, "invalid", "mediaIds must be a list of media ids", field="mediaIds")
    bad = [i for i in ids if not ID_RE.match(i)]
    if bad:
        raise _error(400, "invalid", "Not a media id", field="mediaIds", ids=bad[:10])
    return list(dict.fromkeys(ids))  # de-duplicated, first wins


def _text(body: dict, field: str, limit: int, required: bool) -> Optional[str]:
    if field not in body:
        if required:
            raise _error(400, "invalid", f"{field} is required", field=field)
        return None
    value = body[field]
    if not isinstance(value, str):
        raise _error(400, "invalid", f"{field} must be text", field=field)
    value = value.strip()
    if required and not value:
        raise _error(400, "invalid", f"{field} is required", field=field)
    if len(value) > limit:
        raise _error(400, "invalid", f"{field} is at most {limit} characters", field=field)
    return value


# --------------------------------------------------------------------------- cursor


def _encode_cursor(key: tuple) -> str:
    return base64.urlsafe_b64encode(json.dumps(list(key), separators=(",", ":")).encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> Optional[tuple]:
    if not cursor:
        return None
    try:
        key = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise _error(400, "bad_cursor", "Unknown cursor")
    if not isinstance(key, list) or not key:
        raise _error(400, "bad_cursor", "Unknown cursor")
    return tuple(key)


def _limit(raw: Optional[str]) -> int:
    if raw in (None, ""):
        return PAGE_DEFAULT
    try:
        n = int(raw)
    except ValueError:
        raise _error(400, "invalid", "limit must be a number", field="limit")
    return max(1, min(PAGE_MAX, n))


# --------------------------------------------------------------------------- albums


@router.get("")
def list_albums(request: Request, owner: Any = Depends(current_owner)):
    q = request.query_params
    visibility = q.get("visibility") or "all"
    if visibility not in ("public", "private", "all"):
        raise _error(400, "invalid", "visibility is public, private or all", field="visibility")
    albums = _list(ALBUMS_TABLE)
    if not owner:
        albums = [a for a in albums if not a.get("private")]
    elif visibility != "all":
        albums = [a for a in albums if bool(a.get("private")) == (visibility == "private")]
    sort = q.get("sort") or "newest"
    if sort not in ("newest", "manual"):
        raise _error(400, "invalid", "sort is newest or manual", field="sort")
    after = _decode_cursor(q.get("cursor") or q.get("after") or "")
    limit = _limit(q.get("limit"))
    if sort == "manual":
        # The owner's order; the cursor is ["manual", <albums already sent>].
        albums = _manual_order(albums)
        start = 0
        if after:
            if len(after) != 2 or after[0] != "manual" or not isinstance(after[1], int) or after[1] < 0:
                raise _error(400, "bad_cursor", "Unknown cursor")
            start = after[1]
        rest = albums[start:]
        page = rest[:limit]
        more = len(rest) > limit
        nxt_key: Optional[tuple] = ("manual", start + limit) if more else None
    else:
        # Newest first; the cursor is the (createdAt, id) of the last album sent.
        albums.sort(key=lambda a: (str(a.get("created_at") or ""), str(a.get("id"))), reverse=True)
        if after:
            albums = [a for a in albums if (str(a.get("created_at") or ""), str(a.get("id"))) < tuple(map(str, after))]
        page = albums[:limit]
        more = len(albums) > limit
        nxt_key = (str(page[-1].get("created_at") or ""), str(page[-1]["id"])) if more else None
    items: dict[str, list[dict]] = {}
    for row in _list(ITEMS_TABLE):
        items.setdefault(str(row.get("album_id")), []).append(row)
    out = [_album_view(a, sorted(items.get(str(a["id"]), []), key=_item_order), owner) for a in page]
    nxt = _encode_cursor(nxt_key) if nxt_key else ""
    return {"$axf": "xg-list@1", "items": out, "next": nxt}


@router.post("", status_code=201)
def create_album(body: Any = Body(None), owner: Any = Depends(require_owner)):
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    title = _text(body, "title", TITLE_MAX, True)
    description = _text(body, "description", DESCRIPTION_MAX, False) or ""
    private = body.get("private", False)
    if not isinstance(private, bool):
        raise _error(400, "invalid", "private must be true or false", field="private")
    now = _now()
    # The album's name is its link (xgallery.amberxai.com/<link>) when that link is free; else the owner picks one.
    taken = {str(a["link"]) for a in _list(ALBUMS_TABLE) if a.get("link")}
    album = {"id": "a_" + secrets.token_urlsafe(9).replace("-", "x").replace("_", "y"), "title": title,
             "description": description, "cover_media_id": None, "private": private,
             "link": free_link(title, taken), "created_at": now, "updated_at": now}
    _put(ALBUMS_TABLE, album["id"], album)
    return _album_view(album, [], owner)


@router.get("/{album_id}")
def get_album(album_id: str, request: Request, owner: Any = Depends(current_owner)):
    album, granted = _load_visible(request, owner, album_id)
    share = request.query_params.get("share", "") if granted else ""
    return _album_view(album, _items(album_id), owner, share)


@router.patch("/{album_id}")
def update_album(album_id: str, body: Any = Body(None), owner: Any = Depends(require_owner)):
    album = _load_album(album_id)
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    if "private" in body or "password" in body:
        raise _error(400, "invalid", "Privacy is changed through /privacy", field="private")
    title = _text(body, "title", TITLE_MAX, False)
    if title is not None:
        if not title:
            raise _error(400, "invalid", "title is required", field="title")
        album["title"] = title
    description = _text(body, "description", DESCRIPTION_MAX, False)
    if description is not None:
        album["description"] = description
    items = _items(album_id)
    for field in ("cover", "coverMediaId"):
        if field in body:
            cover = body[field]
            if cover is not None and (not isinstance(cover, str) or cover not in {str(i["media_id"]) for i in items}):
                raise _error(409, "not_in_album", "The cover must be an item of the album", field=field)
            album["cover_media_id"] = cover
    album["updated_at"] = _now()
    _put(ALBUMS_TABLE, album_id, album)
    return _album_view(album, items, owner)


@router.delete("/{album_id}", status_code=204)
def delete_album(album_id: str, owner: Any = Depends(require_owner)):
    _load_album(album_id)
    for item in _items(album_id):
        _delete(ITEMS_TABLE, _item_id(album_id, str(item["media_id"])))
    for share in _list(SHARES_TABLE):
        if str(share.get("album_id") or share.get("albumId") or "") == album_id and share.get("id"):
            _delete(SHARES_TABLE, str(share["id"]))
    _delete(ALBUMS_TABLE, album_id)
    return Response(status_code=204)


# --------------------------------------------------------------------------- items


@router.get("/{album_id}/items")
def list_items(album_id: str, request: Request, owner: Any = Depends(current_owner)):
    q = request.query_params
    kind = q.get("kind") or "all"
    if kind not in KINDS:
        raise _error(400, "invalid", "kind is photo, video or all", field="kind")
    _album, granted = _load_visible(request, owner, album_id)
    share = q.get("share", "") if granted else ""
    rows = _items(album_id)
    if kind != "all":
        rows = [r for r in rows if r.get("kind") == kind]
    after = _decode_cursor(q.get("cursor") or q.get("after") or "")
    if after:
        if len(after) != 3 or not isinstance(after[0], int):
            raise _error(400, "bad_cursor", "Unknown cursor")
        rows = [r for r in rows if _item_order(r) > (after[0], str(after[1]), str(after[2]))]
    limit = _limit(q.get("limit"))
    out: list[dict] = []
    last: Optional[dict] = None
    for row in rows:
        if len(out) >= limit:
            break
        last = row
        media = _get(MEDIA_TABLE, str(row["media_id"]))
        if _visible_media(media, owner):
            out.append(_media_view(media, owner, share))
    more = last is not None and rows.index(last) < len(rows) - 1
    nxt = _encode_cursor(_item_order(last)) if more else ""
    if granted:  # an answer produced under a share must not be cached
        return _private_json({"$axf": "xg-list@1", "items": out, "next": nxt})
    return {"$axf": "xg-list@1", "items": out, "next": nxt}


def _private_json(payload: dict) -> Response:
    return Response(json.dumps(payload, separators=(",", ":")), media_type="application/json",
                    headers={"Cache-Control": "private, no-store"})


@router.post("/{album_id}/items")
def add_items(album_id: str, body: Any = Body(None), owner: Any = Depends(require_owner)):
    album = _load_album(album_id)
    ids = _body_ids(body)
    if len(ids) > ADD_MAX:
        raise _error(400, "invalid", f"At most {ADD_MAX} media per request", field="mediaIds")
    existing = {str(r["media_id"]): r for r in _items(album_id)}
    position = max((r.get("position") for r in existing.values() if isinstance(r.get("position"), int)), default=-1)
    added, already, missing = [], [], []
    now = _now()
    for mid in ids:
        if mid in existing:
            already.append(mid)
            continue
        media = _get(MEDIA_TABLE, mid)
        if not media:
            missing.append(mid)
            continue
        position += 1
        _put(ITEMS_TABLE, _item_id(album_id, mid), {"album_id": album_id, "media_id": mid, "kind": media.get("kind"),
                                                   "position": position, "added_at": now})
        added.append(mid)
    if added:
        album["updated_at"] = now
        _put(ALBUMS_TABLE, album_id, album)
    return {"$axf": "xg-album-items@1", "added": added, "already": already, "missing": missing}


@router.delete("/{album_id}/items/{media_id}", status_code=204)
def remove_item(album_id: str, media_id: str, owner: Any = Depends(require_owner)):
    album = _load_album(album_id)
    _check_id(media_id)
    if not _get(ITEMS_TABLE, _item_id(album_id, media_id)):
        raise _not_found()
    _delete(ITEMS_TABLE, _item_id(album_id, media_id))
    if album.get("cover_media_id") == media_id:
        album["cover_media_id"] = None
    album["updated_at"] = _now()
    _put(ALBUMS_TABLE, album_id, album)
    return Response(status_code=204)


@router.put("/{album_id}/items/order", status_code=204)
def reorder_items(album_id: str, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _load_album(album_id)
    ids = _body_ids(body)
    rows = {str(r["media_id"]): r for r in _items(album_id)}
    if set(ids) != set(rows) or len(ids) != len(rows):
        raise _error(409, "conflict", "The order must name exactly the album's items",
                     missing=sorted(set(rows) - set(ids))[:50], unknown=sorted(set(ids) - set(rows))[:50])
    for position, mid in enumerate(ids):
        row = rows[mid]
        if row.get("position") != position:
            _put(ITEMS_TABLE, _item_id(album_id, mid), {**row, "position": position})
    return Response(status_code=204)
