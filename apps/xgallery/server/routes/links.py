"""Public album links for X Gallery: `xgallery.amberxai.com/<link name>` opens one public album, signed in or not.

The web app serves its shell for `/<link name>` (main.py's catch-all); the page reads the album through the visitor
routes below. Link names come from `..linknames` (one function, one reserved list).

Visitor routes (no sign-in; each answers that one album only: no other album, no feed, nothing of the owner's)
  GET /api/link/{name}                          the album: title, description, cover, counts, its own link
  GET /api/link/{name}/items?kind=&cursor=      its photos and videos in album order (kind = photo | video | all)
  GET /api/link/{name}/media/{media_id}/file    the original (Range requests answered 206 for video seeking)
  GET /api/link/{name}/media/{media_id}/thumb   the thumbnail

  Capitals, spaces and stray characters in `{name}` do not matter (it is put through `link_name`). A private album,
  a name nobody has, and a photo that is not in the album all get the very same answer (`_nothing`: same status,
  body and headers), so nobody learns a private album is there. Public or private is read from the album row on
  every request, files included, and every answer is `no-store`: making an album private stops its link at once.

Owner routes
  GET    /api/albums/{id}/link                  { link, url, public, live }
  PUT    /api/albums/{id}/link                  { link } -> the cleaned-up name; 409 link_taken / link_reserved,
                                                400 link_empty
  DELETE /api/albums/{id}/link                  the album has no link any more
  GET    /api/links/check?name=&albumId=        { link, ok, reason } before saving (albumId = the album being edited)

The public album called AmberX (link `amberx`) is made when the server starts, and on the first visit to its link,
when no album has that link or that name; it has a fixed id, so two starts never make a second one.
"""
from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .. import store
from ..deps import require_owner
from ..linknames import MAX_LEN, RESERVED, link_name, refusal
from .albums import (ALBUMS_TABLE, ID_RE, ITEMS_TABLE, KINDS, MEDIA_TABLE, _decode_cursor, _encode_cursor, _item_order,
                     _items, _limit, _load_album, _visible_media)
from .share import _check_origin

log = logging.getLogger("xgallery.links")

router = APIRouter(tags=["links"])

PUBLIC_URL_ENV = "XGALLERY_PUBLIC_URL"
DEFAULT_PUBLIC_URL = "https://xgallery.amberxai.com"
NO_STORE = {"Cache-Control": "no-store", "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff"}
AMBERX_ID = "a_amberx"
AMBERX_TITLE = "AmberX"
AMBERX_LINK = "amberx"

REASONS = {
    "empty": (400, "link_empty", "Use at least one letter or number"),
    "reserved": (409, "link_reserved", "The app itself uses this word, pick another"),
    "taken": (409, "link_taken", "Another album already has this link"),
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _base_url() -> str:
    return (os.environ.get(PUBLIC_URL_ENV, "").strip().rstrip("/")) or DEFAULT_PUBLIC_URL


def link_url(name: str) -> str:
    return f"{_base_url()}/{name}"


def _albums() -> list[dict]:
    return [a for a in store.table(ALBUMS_TABLE).list() or [] if isinstance(a, dict) and a.get("id")]


def links_in_use(except_id: str = "") -> set[str]:
    return {str(a["link"]) for a in _albums() if a.get("link") and str(a["id"]) != except_id}


def album_link(album: dict) -> Optional[str]:
    value = album.get("link")
    return value if isinstance(value, str) and value else None


# --------------------------------------------------------------------------- the AmberX album


def ensure_amberx() -> Optional[dict]:
    """The album called AmberX: made public with link `amberx` when no album has that link or that name. An album
    that already exists is left as the owner set it (only a missing link is filled in). Never makes a second one."""
    albums = _albums()
    for album in albums:
        if album.get("link") == AMBERX_LINK:
            return album
    for album in albums:
        if link_name(album.get("title")) == AMBERX_LINK:
            if not album_link(album):
                album = {**album, "link": AMBERX_LINK, "updated_at": _now()}
                store.table(ALBUMS_TABLE).put(str(album["id"]), album)
            return album
    existing = store.table(ALBUMS_TABLE).get(AMBERX_ID)
    if isinstance(existing, dict):
        return existing
    now = _now()
    album = {"id": AMBERX_ID, "title": AMBERX_TITLE, "description": "", "cover_media_id": None, "private": False,
             "link": AMBERX_LINK, "created_at": now, "updated_at": now}
    store.table(ALBUMS_TABLE).put(AMBERX_ID, album)
    log.info("made the public album AmberX (/%s)", AMBERX_LINK)
    return album


def _startup() -> None:
    if not store.configured():
        return
    try:
        ensure_amberx()
    except Exception as exc:  # the data store may still be starting; the first visit to /amberx tries again
        log.warning("could not make the AmberX album yet: %s", exc)


router.add_event_handler("startup", _startup)


# --------------------------------------------------------------------------- visitor side


def _nothing() -> JSONResponse:
    """The one answer for a private album, a name nobody has and a file the album does not hold."""
    return JSONResponse({"code": "not_found", "message": "Not found"}, status_code=404, headers=dict(NO_STORE))


def _public_album(raw: str) -> Optional[dict]:
    """The public album with this link name, read fresh, else None (private and unknown alike)."""
    name = link_name(raw)
    if not name or name in RESERVED or len(raw) > 4 * MAX_LEN:
        return None
    found = next((a for a in _albums() if a.get("link") == name), None)
    if found is None and name == AMBERX_LINK:
        found = ensure_amberx()
    if not found or found.get("private"):
        return None
    return found


def _media_view(name: str, row: dict) -> dict:
    mid = row["id"]
    base = f"/api/link/{quote(name, safe='')}/media/{quote(str(mid), safe='')}"
    return {
        "id": mid,
        "kind": row.get("kind"),
        "contentType": row.get("content_type") or row.get("contentType"),
        "width": row.get("width"),
        "height": row.get("height"),
        "duration": row.get("duration"),
        "caption": row.get("caption") or "",
        "createdAt": row.get("created_at") or row.get("createdAt"),
        "url": f"{base}/file",
        "thumbUrl": f"{base}/thumb" if row.get("thumb") else None,
    }


def _visible_items(album_id: str) -> list[tuple[dict, dict]]:
    out = []
    for item in _items(album_id):
        media = store.table(MEDIA_TABLE).get(str(item["media_id"]))
        if isinstance(media, dict) and _visible_media(media, None):
            out.append((item, media))
    return out


def _visitor_album(album: dict) -> dict:
    name = str(album["link"])
    held = _visible_items(str(album["id"]))
    by_id = {str(m["id"]): m for _i, m in held}
    cover_id = album.get("cover_media_id")
    cover = by_id.get(str(cover_id)) if cover_id else None
    if cover is None and held:
        cover = held[0][1]
    return {
        "$axf": "xg-public-album@1",
        "link": name,
        "url": link_url(name),
        "title": album.get("title") or "",
        "description": album.get("description") or "",
        "cover": _media_view(name, cover) if cover else None,
        "photoCount": sum(1 for _i, m in held if m.get("kind") == "photo"),
        "videoCount": sum(1 for _i, m in held if m.get("kind") == "video"),
        "createdAt": album.get("created_at"),
        "updatedAt": album.get("updated_at"),
    }


@router.get("/api/link/{name}")
def visitor_album(name: str):
    album = _public_album(name)
    if not album:
        return _nothing()
    return JSONResponse(_visitor_album(album), headers=dict(NO_STORE))


@router.get("/api/link/{name}/items")
def visitor_items(name: str, request: Request):
    album = _public_album(name)
    if not album:
        return _nothing()
    q = request.query_params
    kind = q.get("kind") or "all"
    if kind not in KINDS:
        raise HTTPException(400, {"code": "invalid", "message": "kind is photo, video or all", "field": "kind"})
    rows = _visible_items(str(album["id"]))
    if kind != "all":
        rows = [(i, m) for i, m in rows if m.get("kind") == kind]
    after = _decode_cursor(q.get("cursor") or q.get("after") or "")
    if after:
        if len(after) != 3 or not isinstance(after[0], int):
            raise HTTPException(400, {"code": "bad_cursor", "message": "Unknown cursor"})
        rows = [(i, m) for i, m in rows if _item_order(i) > (after[0], str(after[1]), str(after[2]))]
    limit = _limit(q.get("limit"))
    page = rows[:limit]
    nxt = _encode_cursor(_item_order(page[-1][0])) if len(rows) > limit else ""
    payload = {"$axf": "xg-list@1", "items": [_media_view(str(album["link"]), m) for _i, m in page], "next": nxt}
    return JSONResponse(payload, headers=dict(NO_STORE))


def _album_media(name: str, media_id: str) -> Optional[dict]:
    """The media row when the public album with this link holds it and a visitor may see it, else None."""
    album = _public_album(name)
    if not album or not ID_RE.match(media_id or ""):
        return None
    if not store.table(ITEMS_TABLE).get(f"{album['id']}/{media_id}"):
        return None
    media = store.table(MEDIA_TABLE).get(media_id)
    return media if isinstance(media, dict) and _visible_media(media, None) else None


def _send_blob(key: str, content_type: str, request: Request) -> Response:
    stream = getattr(store.blobs, "stream", None)
    if callable(stream):
        out = stream(key, request.headers.get("range"), None, "no-store")
        if out.status_code == 404:
            return _nothing()
        if out.status_code in (200, 206):
            out.headers["Content-Type"] = content_type
        out.headers["X-Content-Type-Options"] = "nosniff"
        out.headers["Referrer-Policy"] = NO_STORE["Referrer-Policy"]
        return out
    found = store.blobs.get(key)
    if not found:
        return _nothing()
    return Response(found[0], media_type=content_type, headers=dict(NO_STORE))


@router.get("/api/link/{name}/media/{media_id}/file")
def visitor_file(name: str, media_id: str, request: Request):
    media = _album_media(name, media_id)
    if not media or not media.get("blob"):
        return _nothing()
    return _send_blob(str(media["blob"]), media.get("content_type") or "application/octet-stream", request)


@router.get("/api/link/{name}/media/{media_id}/thumb")
def visitor_thumb(name: str, media_id: str, request: Request):
    media = _album_media(name, media_id)
    if not media or not media.get("thumb"):
        return _nothing()
    return _send_blob(str(media["thumb"]), "image/jpeg", request)


# --------------------------------------------------------------------------- owner side


def _link_view(album: dict) -> dict:
    name = album_link(album)
    public = not bool(album.get("private"))
    return {"$axf": "xg-album-link@1", "albumId": album["id"], "link": name, "url": link_url(name) if name else None,
            "public": public, "live": bool(name) and public}


def _refuse(reason: str, name: str) -> HTTPException:
    status, code, message = REASONS[reason]
    return HTTPException(status, {"code": code, "message": message, "field": "link", "link": name})


@router.get("/api/albums/{album_id}/link")
def get_link(album_id: str, owner: Any = Depends(require_owner)):
    return JSONResponse(_link_view(_load_album(album_id)), headers=dict(NO_STORE))


@router.put("/api/albums/{album_id}/link")
def put_link(album_id: str, request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _check_origin(request)
    album = _load_album(album_id)
    if not isinstance(body, dict) or not isinstance(body.get("link"), str):
        raise HTTPException(400, {"code": "invalid", "message": "link must be text", "field": "link"})
    name = link_name(body["link"])
    reason = refusal(name, links_in_use(except_id=album_id))
    if reason:
        raise _refuse(reason, name)
    if album.get("link") != name:
        album = {**album, "link": name, "updated_at": _now()}
        store.table(ALBUMS_TABLE).put(album_id, album)
    return JSONResponse(_link_view(album), headers=dict(NO_STORE))


@router.delete("/api/albums/{album_id}/link")
def delete_link(album_id: str, request: Request, owner: Any = Depends(require_owner)):
    _check_origin(request)
    album = _load_album(album_id)
    if album.get("link"):
        album = {**album, "link": None, "updated_at": _now()}
        store.table(ALBUMS_TABLE).put(album_id, album)
    return JSONResponse(_link_view(album), headers=dict(NO_STORE))


@router.get("/api/links/check")
def check_link(request: Request, owner: Any = Depends(require_owner)):
    q = request.query_params
    name = link_name(q.get("name") or "")
    reason = refusal(name, links_in_use(except_id=q.get("albumId") or ""))
    message = REASONS[reason][2] if reason else ""
    return JSONResponse({"link": name, "url": link_url(name) if name else None, "ok": reason is None,
                         "reason": REASONS[reason][1] if reason else None, "message": message},
                        headers=dict(NO_STORE))
