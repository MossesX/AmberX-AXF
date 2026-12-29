"""Library management for X Gallery (xgallery@1): upload into an album, act on many items at once, album order and
favorites.

Owner routes (a visitor gets 401 from every one of them, and nothing is written)
  POST   /api/media/upload                    multipart, ONE `file` part, optional `albumId` and `caption`.
                                              One request per file, so each file has its own progress and a failed
                                              one is sent again on its own. The media id comes from the bytes
                                              (SHA-256), so the same file sent again (after a failure, a lost answer
                                              or a double tap) lands on the same item: no second copy. 201 when the
                                              item was made, 200 when it was already there; it is added to the album
                                              either way (once). -> xg-upload@1
  POST   /api/media/bulk                      { action, mediaIds, fromAlbumId?, toAlbumId?, confirm? } -> xg-bulk@1
                                              action move   (fromAlbumId -> toAlbumId)
                                                     copy   (-> toAlbumId; stays where it was)
                                                     remove (from fromAlbumId; stays in the library)
                                                     delete (gone everywhere, bytes too; needs confirm: true)
                                              Every id is answered: `done`, or `skipped` with a reason.
  PUT    /api/albums/order                    { albumIds: [...] } every album, in the new order (GET /api/albums?sort=manual)
  GET    /api/favorites?kind=media|album|all  the owner's favorites, newest first -> xg-list@1
  PUT    /api/favorites/{kind}/{id}           mark (kind media | album) -> xg-favorite@1
  DELETE /api/favorites/{kind}/{id}           unmark -> xg-favorite@1

Albums are created, renamed and given a cover in `albums.py` (POST / PATCH /api/albums), switched between public and
private in `share.py` (PUT /api/albums/{id}/privacy); share links are made and removed there too.

Storage: the gallery's own tables through `..store` (`xg_media`, `xg_albums`, `xg_album_items`, `xg_post_media`);
the bytes are blobs under `media/<id>/`. A favorite is the `favorite_at` field on the media or album row (one owner,
so one flag per row); the album order is `sort_order` on the album row. Nothing is written to disk.
"""
from __future__ import annotations

import hashlib
import logging
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .. import store
from ..deps import require_owner
from . import albums as albums_routes
from . import media as media_routes
from .share import _check_origin

log = logging.getLogger("xgallery.library")

router = APIRouter(tags=["library"])

MEDIA_TABLE = "xg_media"
ALBUMS_TABLE = "xg_albums"
ITEMS_TABLE = "xg_album_items"
POST_MEDIA_TABLE = "xg_post_media"

ACTIONS = ("move", "copy", "remove", "delete")
BULK_MAX = 500
FAVORITE_KINDS = ("media", "album")

_error = albums_routes._error
_not_found = albums_routes._not_found
_now = albums_routes._now
_get = albums_routes._get
_list = albums_routes._list
_put = albums_routes._put
_delete = albums_routes._delete


def _no_store(payload: dict, status: int = 200) -> JSONResponse:
    return JSONResponse(payload, status_code=status, headers={"Cache-Control": "no-store"})


def _object(body: Any) -> dict:
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    return body


def _album_id(body: dict, field: str, required: bool) -> Optional[str]:
    value = body.get(field)
    if value in (None, ""):
        if required:
            raise _error(400, "invalid", f"{field} is required", field=field)
        return None
    if not isinstance(value, str) or not albums_routes.ID_RE.match(value):
        raise _error(400, "invalid", f"{field} is not an album id", field=field)
    if not _get(ALBUMS_TABLE, value):
        raise _error(404, "not_found", "No such album", field=field)
    return value


def _add_to_album(album_id: str, media: dict, now: str) -> bool:
    """Put the item at the end of the album; False when it is already in it."""
    if _get(ITEMS_TABLE, albums_routes._item_id(album_id, media["id"])):
        return False
    rows = albums_routes._items(album_id)
    position = max((r["position"] for r in rows if isinstance(r.get("position"), int)), default=-1) + 1
    _put(ITEMS_TABLE, albums_routes._item_id(album_id, media["id"]),
         {"album_id": album_id, "media_id": media["id"], "kind": media.get("kind"), "position": position, "added_at": now})
    return True


def _remove_from_album(album_id: str, media_id: str) -> bool:
    if not _get(ITEMS_TABLE, albums_routes._item_id(album_id, media_id)):
        return False
    _delete(ITEMS_TABLE, albums_routes._item_id(album_id, media_id))
    return True


def _touch_albums(album_ids: set[str], dropped: set[str], now: str) -> None:
    """Mark the albums changed; a cover that left its album is cleared."""
    for album_id in album_ids:
        album = _get(ALBUMS_TABLE, album_id)
        if not album:
            continue
        if album.get("cover_media_id") in dropped and not _get(ITEMS_TABLE, albums_routes._item_id(album_id, album["cover_media_id"])):
            album["cover_media_id"] = None
        album["updated_at"] = now
        _put(ALBUMS_TABLE, album_id, album)


# --------------------------------------------------------------------------- upload


def _media_id(digest: str) -> str:
    return "h" + digest[:39]


def _stored_whole(row: Optional[dict], digest: str) -> bool:
    """The item is there with all its bytes (a failure part-way left the row out, or a blob missing)."""
    if not row or row.get("sha256") != digest or not row.get("blob"):
        return False
    for key in (row.get("blob"), row.get("thumb")):
        if key and store.blobs.head(key) is None:
            return False
    return True


@router.post("/api/media/upload")
async def upload_one(request: Request, owner: Any = Depends(require_owner)):
    _check_origin(request)
    cap = media_routes.max_upload_bytes()
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > cap + media_routes.CHUNK:
        raise _error(413, "too_large", "The file is larger than the gallery takes", maxBytes=cap)
    try:
        form = await request.form()
    except Exception:
        raise _error(400, "bad_request", "A multipart form with one file is expected")
    files = media_routes._uploads(form.getlist("file")) + media_routes._uploads(form.getlist("files"))
    if len(files) != 1:
        raise _error(400, "one_file", "Send one file per request (each file gets its own progress and retry)", count=len(files))
    upload = files[0]
    album_raw = form.get("albumId")
    album_id = await run_in_threadpool(_album_id, {"albumId": album_raw if isinstance(album_raw, str) else None}, "albumId", False)
    caption_raw = form.get("caption")
    caption = caption_raw.strip()[:media_routes.CAPTION_MAX] if isinstance(caption_raw, str) else ""

    data = await media_routes._read_capped(upload, cap)
    if not data:
        raise _error(400, "empty_file", "The file is empty", file=upload.filename)
    sniffed = media_routes.sniff(data[:512])
    if sniffed is None:
        raise _error(415, "unsupported_type", "Not a photo or video the gallery can show", file=upload.filename)
    kind, ctype = sniffed
    digest = hashlib.sha256(data).hexdigest()
    mid = _media_id(digest)

    existing = await run_in_threadpool(_get, MEDIA_TABLE, mid)
    duplicate = await run_in_threadpool(_stored_whole, existing, digest)
    if duplicate:
        row = existing
    else:
        width = height = duration = None
        if kind == "photo":
            thumb, width, height = await run_in_threadpool(media_routes.photo_thumbnail, data)
        else:
            thumb, width, height, duration = await run_in_threadpool(media_routes.video_poster, data, media_routes._EXT[ctype])
            if thumb is not None:
                small, _, _ = await run_in_threadpool(media_routes.photo_thumbnail, thumb)
                thumb = small or thumb
        blob_key = f"media/{mid}/original.{media_routes._EXT[ctype]}"
        thumb_key = f"media/{mid}/thumb.jpg" if thumb else None
        # Bytes first, the row last: a request that fails part-way leaves no item, and sending it again finishes it.
        await run_in_threadpool(store.blobs.put, blob_key, data, ctype)
        if thumb_key:
            await run_in_threadpool(store.blobs.put, thumb_key, thumb, media_routes.THUMB_TYPE)
        row = {
            **(existing or {}),
            "id": mid, "kind": kind, "blob": blob_key, "thumb": thumb_key, "content_type": ctype, "size": len(data),
            "width": width, "height": height, "duration": duration, "caption": caption,
            "filename": (upload.filename or "")[:255], "sha256": digest,
            "created_at": (existing or {}).get("created_at") or _now(),
        }
        await run_in_threadpool(_put, MEDIA_TABLE, mid, row)
    added = False
    if album_id:
        now = _now()
        added = await run_in_threadpool(_add_to_album, album_id, row, now)
        if added:
            await run_in_threadpool(_touch_albums, {album_id}, set(), now)
    albums, holders = await media_routes._album_index()
    private = media_routes._private_albums_holding(mid, albums, holders) is not None
    return _no_store({"$axf": "xg-upload@1", "item": media_routes._public_view(row, private, True), "duplicate": duplicate,
                      "albumId": album_id, "addedToAlbum": added}, 200 if duplicate else 201)


# --------------------------------------------------------------------------- many items at once


def _delete_media(row: dict) -> set[str]:
    """Remove an item everywhere: its album places, its place on posts, its bytes, the row. The albums it was in."""
    mid = row["id"]
    held: set[str] = set()
    for item in _list(ITEMS_TABLE):
        if str(item.get("media_id")) == mid and item.get("album_id"):
            held.add(str(item["album_id"]))
            _delete(ITEMS_TABLE, albums_routes._item_id(str(item["album_id"]), mid))
    for link in _list(POST_MEDIA_TABLE):
        if str(link.get("media_id")) == mid and link.get("post_id"):
            _delete(POST_MEDIA_TABLE, f"{link['post_id']}/{mid}")
    for key in (row.get("blob"), row.get("thumb")):
        if key:
            store.blobs.delete(key)
    _delete(MEDIA_TABLE, mid)
    return held


@router.post("/api/media/bulk")
def bulk(request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _check_origin(request)
    body = _object(body)
    action = body.get("action")
    if action not in ACTIONS:
        raise _error(400, "invalid", "action is move, copy, remove or delete", field="action")
    ids = albums_routes._body_ids(body)
    if not ids:
        raise _error(400, "invalid", "Pick at least one item", field="mediaIds")
    if len(ids) > BULK_MAX:
        raise _error(400, "invalid", f"At most {BULK_MAX} items at once", field="mediaIds")
    source = _album_id(body, "fromAlbumId", action in ("move", "remove"))
    target = _album_id(body, "toAlbumId", action in ("move", "copy"))
    if action == "move" and source == target:
        raise _error(400, "same_album", "Pick a different album to move to", field="toAlbumId")
    if action == "delete" and body.get("confirm") is not True:
        raise _error(400, "confirm_required", "Deleting removes the photos and videos everywhere; send confirm: true", field="confirm")

    now = _now()
    done: list[str] = []
    skipped: list[dict] = []
    touched: set[str] = set()
    dropped: set[str] = set()
    for mid in ids:
        media = _get(MEDIA_TABLE, mid)
        if not media:
            skipped.append({"id": mid, "reason": "missing"})
            continue
        if action == "delete":
            touched |= _delete_media(media)
            dropped.add(mid)
            done.append(mid)
            continue
        if action in ("move", "remove") and not _get(ITEMS_TABLE, albums_routes._item_id(source, mid)):
            skipped.append({"id": mid, "reason": "not_in_album"})
            continue
        if action in ("move", "copy"):
            if _add_to_album(target, media, now):
                touched.add(target)
            elif action == "copy":
                skipped.append({"id": mid, "reason": "already_in_album"})
                continue
        if action in ("move", "remove"):
            _remove_from_album(source, mid)
            touched.add(source)
            dropped.add(mid)
        done.append(mid)
    _touch_albums(touched, dropped, now)
    return _no_store({"$axf": "xg-bulk@1", "action": action, "done": done, "skipped": skipped,
                      "fromAlbumId": source, "toAlbumId": target})


# --------------------------------------------------------------------------- album order


@router.put("/api/albums/order", status_code=204)
def order_albums(request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _check_origin(request)
    body = _object(body)
    ids = body.get("albumIds")
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise _error(400, "invalid", "albumIds must be a list of album ids", field="albumIds")
    rows = {str(a["id"]): a for a in _list(ALBUMS_TABLE) if a.get("id")}
    if len(ids) != len(set(ids)) or set(ids) != set(rows):
        raise _error(409, "conflict", "The order must name every album once",
                     missing=sorted(set(rows) - set(ids))[:50], unknown=sorted(set(ids) - set(rows))[:50])
    for position, album_id in enumerate(ids):
        album = rows[album_id]
        if album.get("sort_order") != position:
            _put(ALBUMS_TABLE, album_id, {**album, "sort_order": position})
    return Response(status_code=204)


# --------------------------------------------------------------------------- favorites


def _favorite_table(kind: str) -> str:
    if kind not in FAVORITE_KINDS:
        raise _not_found()
    return MEDIA_TABLE if kind == "media" else ALBUMS_TABLE


def _set_favorite(kind: str, target_id: str, on: bool) -> dict:
    table = _favorite_table(kind)
    row = _get(table, albums_routes._check_id(target_id))
    if not row:
        raise _not_found()
    if on and not row.get("favorite_at"):
        row["favorite_at"] = _now()
        _put(table, target_id, row)
    elif not on and row.get("favorite_at"):
        row.pop("favorite_at", None)
        _put(table, target_id, row)
    return {"$axf": "xg-favorite@1", "kind": kind, "id": target_id, "favorite": on, "favoritedAt": row.get("favorite_at")}


@router.put("/api/favorites/{kind}/{target_id}")
def mark_favorite(kind: str, target_id: str, request: Request, owner: Any = Depends(require_owner)):
    _check_origin(request)
    return _no_store(_set_favorite(kind, target_id, True))


@router.delete("/api/favorites/{kind}/{target_id}")
def unmark_favorite(kind: str, target_id: str, request: Request, owner: Any = Depends(require_owner)):
    _check_origin(request)
    return _no_store(_set_favorite(kind, target_id, False))


@router.get("/api/favorites")
def list_favorites(request: Request, owner: Any = Depends(require_owner)):
    kind = request.query_params.get("kind") or "all"
    if kind not in FAVORITE_KINDS + ("all",):
        raise _error(400, "invalid", "kind is media, album or all", field="kind")
    out: list[dict] = []
    if kind in ("media", "all"):
        albums, holders = albums_index()
        for row in _list(MEDIA_TABLE):
            if row.get("favorite_at") and row.get("id"):
                private = media_routes._private_albums_holding(str(row["id"]), albums, holders) is not None
                out.append({"kind": "media", "id": row["id"], "favoritedAt": row["favorite_at"],
                            "media": media_routes._public_view(row, private, owner)})
    if kind in ("album", "all"):
        for album in _list(ALBUMS_TABLE):
            if album.get("favorite_at") and album.get("id"):
                out.append({"kind": "album", "id": album["id"], "favoritedAt": album["favorite_at"],
                            "album": albums_routes._album_view(album, albums_routes._items(str(album["id"])), owner)})
    out.sort(key=lambda f: (str(f["favoritedAt"]), f["id"]), reverse=True)
    return _no_store({"$axf": "xg-list@1", "items": out, "next": ""})


def albums_index() -> tuple[dict[str, bool], dict[str, set[str]]]:
    """media.py's album index, from a sync route ({album_id: private}, {media_id: {album_id, …}})."""
    albums = {str(a.get("id")): bool(a.get("private")) for a in _list(ALBUMS_TABLE)}
    holders: dict[str, set[str]] = {}
    for item in _list(ITEMS_TABLE):
        if item.get("media_id") is not None and item.get("album_id") is not None:
            holders.setdefault(str(item["media_id"]), set()).add(str(item["album_id"]))
    return albums, holders
