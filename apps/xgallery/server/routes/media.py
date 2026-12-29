"""Media API for X Gallery (xgallery@1).

Routes
  POST   /api/media                 owner only; multipart upload of one or more photos / videos
  GET    /api/media?kind=&cursor=   library page; visitors see public media only
  GET    /api/media/{id}            one item
  GET    /api/media/{id}/file       the original bytes (HTTP range requests supported)
  GET    /api/media/{id}/thumb      the JPEG thumbnail / video poster
  PATCH  /api/media/{id}            owner only; caption
  DELETE /api/media/{id}            owner only

Upload into a chosen album one file at a time (with retry that makes no second copy), and actions on many items at
once, are in `library.py` (POST /api/media/upload, POST /api/media/bulk).

Visibility: a media item that belongs to at least one album, and only to private albums, is private.
Private media is answered as 404 (never 403, so its existence does not leak) unless the request
carries the owner session or an unlocked share for one of the private albums that hold it.
Media in no album, or in any public album, is public.

Storage: rows in the data-store table ``xg_media`` (namespace ``xgallery``) through ``..store``;
the original and its thumbnail are blobs under ``media/<id>/``.

Environment
  XGALLERY_MAX_UPLOAD_MB   per-file size cap in MiB (default 256, the axf-data blob limit)
"""

from __future__ import annotations

import base64
import binascii
import importlib
import inspect
import io
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .. import store
from ..deps import current_owner, require_owner

log = logging.getLogger("xgallery.media")

router = APIRouter(prefix="/api/media", tags=["media"])

MEDIA_TABLE = "xg_media"
ALBUMS_TABLE = "xg_albums"
ALBUM_ITEMS_TABLE = "xg_album_items"

THUMB_EDGE = 640
THUMB_TYPE = "image/jpeg"
PAGE_DEFAULT = 40
PAGE_MAX = 100
CAPTION_MAX = 2000
CHUNK = 1024 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def max_upload_bytes() -> int:
    raw = os.environ.get("XGALLERY_MAX_UPLOAD_MB", "").strip()
    try:
        mb = float(raw) if raw else 256.0
    except ValueError:
        mb = 256.0
    return max(1, int(mb * 1024 * 1024))


# --------------------------------------------------------------------------- store adapter
# The store client may be sync or async; these helpers accept either and normalise shapes.


async def _aw(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


def _rows(result: Any) -> list[dict]:
    if result is None:
        return []
    if isinstance(result, dict):
        for key in ("rows", "items"):
            if isinstance(result.get(key), list):
                return list(result[key])
        return []
    return [r for r in result if isinstance(r, dict)]


def _bytes(result: Any) -> Optional[bytes]:
    if result is None:
        return None
    if isinstance(result, (bytes, bytearray, memoryview)):
        return bytes(result)
    if isinstance(result, tuple) and result:
        return _bytes(result[0])
    if isinstance(result, dict):
        return _bytes(result.get("data") or result.get("body"))
    for attr in ("content", "data", "body"):
        if hasattr(result, attr):
            return _bytes(getattr(result, attr))
    return None


def _table(name: str):
    return store.table(name)


async def _get_row(name: str, row_id: str) -> Optional[dict]:
    try:
        row = await _aw(_table(name).get(row_id))
    except KeyError:
        return None
    return row if isinstance(row, dict) else None


async def _list_rows(name: str) -> list[dict]:
    return _rows(await _aw(_table(name).list()))


async def _put_row(name: str, row: dict) -> None:
    put = _table(name).put
    try:
        params = [p for p in inspect.signature(put).parameters.values()
                  if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]
    except (TypeError, ValueError):
        params = []
    if len(params) >= 2:
        await _aw(put(row["id"], row))
    else:
        await _aw(put(row))


async def _delete_row(name: str, row_id: str) -> None:
    await _aw(_table(name).delete(row_id))


async def _blob_put(key: str, data: bytes, content_type: str) -> None:
    try:
        await _aw(store.blobs.put(key, data, content_type=content_type))
    except TypeError:
        await _aw(store.blobs.put(key, data, content_type))


async def _blob_get(key: str) -> Optional[bytes]:
    try:
        return _bytes(await _aw(store.blobs.get(key)))
    except KeyError:
        return None


async def _blob_delete(key: str) -> None:
    try:
        await _aw(store.blobs.delete(key))
    except KeyError:
        pass


# --------------------------------------------------------------------------- content sniffing

_MP4_BRANDS = {
    b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1",
    b"M4V ", b"M4VH", b"M4VP", b"dash", b"mmp4", b"f4v ", b"MSNV", b"XAVC",
}
_HEIC_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis"}
_HEIF_BRANDS = {b"mif1", b"msf1"}
_AVIF_BRANDS = {b"avif", b"avis"}


def sniff(head: bytes) -> Optional[tuple[str, str]]:
    """Return (kind, content_type) from the leading bytes, or None when unsupported.

    The filename and the client's declared content type are never consulted.
    """
    if head.startswith(b"\xff\xd8\xff"):
        return "photo", "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "photo", "image/png"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "photo", "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "photo", "image/webp"
    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12]
        brands = {brand}
        size = int.from_bytes(head[0:4], "big")
        end = min(len(head), size if size >= 16 else 16)
        brands.update(head[i:i + 4] for i in range(16, end - 3, 4))
        if brand in _AVIF_BRANDS:
            return "photo", "image/avif"
        if brand in _HEIC_BRANDS:
            return "photo", "image/heic"
        if brand in _HEIF_BRANDS:
            if brands & _AVIF_BRANDS:
                return "photo", "image/avif"
            return "photo", "image/heif"
        if brand == b"qt  ":
            return "video", "video/quicktime"
        if brand.startswith(b"3gp") or brand.startswith(b"3g2"):
            return "video", "video/3gpp"
        if brand in _MP4_BRANDS or brands & _MP4_BRANDS:
            return "video", "video/mp4"
        return None
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "video", "video/webm" if b"webm" in head[:64] else "video/x-matroska"
    return None


_EXT = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
    "image/avif": "avif", "image/heic": "heic", "image/heif": "heif",
    "video/mp4": "mp4", "video/quicktime": "mov", "video/3gpp": "3gp",
    "video/webm": "webm", "video/x-matroska": "mkv",
}


# --------------------------------------------------------------------------- thumbnails


def _pillow():
    try:
        from PIL import Image, ImageOps  # noqa: WPS433 (optional dependency)
    except ImportError:
        return None
    return Image, ImageOps


def photo_thumbnail(data: bytes) -> tuple[Optional[bytes], Optional[int], Optional[int]]:
    """(thumb_jpeg, width, height) via Pillow; (None, None, None) when Pillow cannot read it."""
    mods = _pillow()
    if mods is None:
        return None, None, None
    Image, ImageOps = mods
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.seek(0)
            img = ImageOps.exif_transpose(img)
            width, height = img.size
            img.thumbnail((THUMB_EDGE, THUMB_EDGE))
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGBA")
                bg = Image.new("RGB", img.size, (0, 0, 0))
                bg.paste(img, mask=img.split()[-1])
                img = bg
            out = io.BytesIO()
            img.save(out, "JPEG", quality=82, optimize=True)
            return out.getvalue(), width, height
    except Exception as exc:  # unreadable or unsupported by this Pillow build
        log.info("photo thumbnail skipped: %s", exc)
        return None, None, None


def video_poster(data: bytes, suffix: str) -> tuple[Optional[bytes], Optional[int], Optional[int], Optional[float]]:
    """(poster_jpeg, width, height, duration) via ffprobe/ffmpeg when installed."""
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg and not ffprobe:
        return None, None, None, None
    width = height = None
    duration = None
    poster = None
    with tempfile.TemporaryDirectory(prefix="xg-media-") as tmp:
        src = os.path.join(tmp, f"in.{suffix}")
        with open(src, "wb") as fh:
            fh.write(data)
        if ffprobe:
            try:
                probe = subprocess.run(
                    [ffprobe, "-v", "error", "-select_streams", "v:0",
                     "-show_entries", "stream=width,height:format=duration", "-of", "json", src],
                    capture_output=True, timeout=30, check=False,
                )
                info = json.loads(probe.stdout or b"{}")
                stream = (info.get("streams") or [{}])[0]
                width = int(stream["width"]) if stream.get("width") else None
                height = int(stream["height"]) if stream.get("height") else None
                if info.get("format", {}).get("duration"):
                    duration = round(float(info["format"]["duration"]), 3)
            except (subprocess.SubprocessError, ValueError, OSError) as exc:
                log.info("ffprobe failed: %s", exc)
        if ffmpeg:
            at = "1" if (duration is None or duration > 2) else "0"
            dst = os.path.join(tmp, "poster.jpg")
            try:
                subprocess.run(
                    [ffmpeg, "-v", "error", "-y", "-ss", at, "-i", src, "-frames:v", "1",
                     "-vf", f"scale='min({THUMB_EDGE},iw)':-2", dst],
                    capture_output=True, timeout=60, check=False,
                )
                if os.path.exists(dst) and os.path.getsize(dst) > 0:
                    with open(dst, "rb") as fh:
                        poster = fh.read()
            except (subprocess.SubprocessError, OSError) as exc:
                log.info("ffmpeg poster failed: %s", exc)
    return poster, width, height, duration


# --------------------------------------------------------------------------- visibility


async def _album_index() -> tuple[dict[str, bool], dict[str, set[str]]]:
    """({album_id: private}, {media_id: {album_id, …}})."""
    albums = {str(a.get("id")): bool(a.get("private")) for a in await _list_rows(ALBUMS_TABLE)}
    holders: dict[str, set[str]] = {}
    for item in await _list_rows(ALBUM_ITEMS_TABLE):
        mid, aid = item.get("media_id"), item.get("album_id")
        if mid is not None and aid is not None:
            holders.setdefault(str(mid), set()).add(str(aid))
    return albums, holders


def _private_albums_holding(media_id: str, albums: dict[str, bool], holders: dict[str, set[str]]) -> Optional[set[str]]:
    """The private albums holding a private item, or None when the item is public."""
    held = {a for a in holders.get(media_id, set()) if a in albums}
    if not held:
        return None
    if any(not albums[a] for a in held):
        return None
    return held


async def _share_allows(request: Request, album_id: str) -> bool:
    try:
        share = importlib.import_module(".share", __package__)
    except ImportError:
        return False
    fn = getattr(share, "share_allows", None)
    if fn is None:
        return False
    try:
        return bool(await _aw(fn(request, album_id)))
    except Exception as exc:
        log.warning("share_allows failed: %s", exc)
        return False


async def _may_see(request: Request, owner: Any, media_id: str) -> tuple[bool, bool]:
    """(allowed, private)."""
    albums, holders = await _album_index()
    private_in = _private_albums_holding(media_id, albums, holders)
    if private_in is None:
        return True, False
    if owner:
        return True, True
    for album_id in sorted(private_in):
        if await _share_allows(request, album_id):
            return True, True
    return False, True


def _check_id(media_id: str) -> str:
    if not ID_RE.match(media_id or ""):
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    return media_id


async def _load_visible(request: Request, owner: Any, media_id: str) -> tuple[dict, bool]:
    row = await _get_row(MEDIA_TABLE, _check_id(media_id))
    if not row:
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    allowed, private = await _may_see(request, owner, media_id)
    if not allowed:
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    return row, private


def _public_view(row: dict, private: bool, owner: Any) -> dict:
    mid = row["id"]
    out = {
        "id": mid,
        "kind": row.get("kind"),
        "contentType": row.get("content_type"),
        "size": row.get("size"),
        "width": row.get("width"),
        "height": row.get("height"),
        "duration": row.get("duration"),
        "caption": row.get("caption") or "",
        "createdAt": row.get("created_at"),
        "url": f"/api/media/{mid}/file",
        "thumbUrl": f"/api/media/{mid}/thumb" if row.get("thumb") else None,
    }
    if owner:
        out["private"] = private
        out["filename"] = row.get("filename")
        out["favorite"] = bool(row.get("favorite_at"))
    return out


# --------------------------------------------------------------------------- cursor


def _encode_cursor(row: dict) -> str:
    raw = f"{row.get('created_at') or ''}|{row['id']}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str) -> Optional[tuple[str, str]]:
    if not cursor:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        created, _, mid = raw.rpartition("|")
    except (binascii.Error, UnicodeDecodeError, ValueError):
        raise HTTPException(status_code=400, detail={"code": "bad_cursor"})
    if not mid:
        raise HTTPException(status_code=400, detail={"code": "bad_cursor"})
    return created, mid


def _sort_key(row: dict) -> tuple[str, str]:
    return str(row.get("created_at") or ""), str(row.get("id") or "")


# --------------------------------------------------------------------------- routes


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


async def _read_capped(upload: UploadFile, cap: int) -> bytes:
    buf = bytearray()
    while True:
        chunk = await upload.read(CHUNK)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > cap:
            raise HTTPException(
                status_code=413,
                detail={"code": "too_large", "file": upload.filename, "maxBytes": cap},
            )
    return bytes(buf)


def _uploads(values: Iterable[Any]) -> list[UploadFile]:
    return [v for v in values if hasattr(v, "read") and hasattr(v, "filename")]


@router.post("", dependencies=[Depends(require_owner)], status_code=201)
async def upload_media(request: Request):
    """Multipart form: one or more ``file`` / ``files`` parts, optional ``caption``."""
    cap = max_upload_bytes()
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > cap * 20 + CHUNK:
        raise HTTPException(status_code=413, detail={"code": "too_large", "maxBytes": cap})
    try:
        form = await request.form()
    except Exception:
        raise HTTPException(status_code=400, detail={"code": "bad_request", "message": "multipart form expected"})
    files = _uploads(form.getlist("files")) + _uploads(form.getlist("file"))
    if not files:
        raise HTTPException(status_code=400, detail={"code": "bad_request", "message": "no file"})
    caption_raw = form.get("caption")
    caption = caption_raw.strip()[:CAPTION_MAX] if isinstance(caption_raw, str) else ""

    # Read and sniff everything first so a bad file rejects the whole request before any write.
    staged: list[tuple[UploadFile, bytes, str, str]] = []
    for upload in files:
        data = await _read_capped(upload, cap)
        if not data:
            raise HTTPException(status_code=400, detail={"code": "empty_file", "file": upload.filename})
        sniffed = sniff(data[:512])
        if sniffed is None:
            raise HTTPException(
                status_code=415,
                detail={"code": "unsupported_type", "file": upload.filename},
            )
        staged.append((upload, data, sniffed[0], sniffed[1]))

    created: list[dict] = []
    for upload, data, kind, ctype in staged:
        mid = uuid.uuid4().hex
        width = height = None
        duration = None
        if kind == "photo":
            thumb, width, height = await run_in_threadpool(photo_thumbnail, data)
        else:
            thumb, width, height, duration = await run_in_threadpool(video_poster, data, _EXT[ctype])
            if thumb is not None:
                # Normalise the poster through Pillow when present (size, colour space).
                small, _, _ = await run_in_threadpool(photo_thumbnail, thumb)
                thumb = small or thumb
        blob_key = f"media/{mid}/original.{_EXT[ctype]}"
        thumb_key = f"media/{mid}/thumb.jpg" if thumb else None
        await _blob_put(blob_key, data, ctype)
        if thumb_key:
            await _blob_put(thumb_key, thumb, THUMB_TYPE)
        row = {
            "id": mid,
            "kind": kind,
            "blob": blob_key,
            "thumb": thumb_key,
            "content_type": ctype,
            "size": len(data),
            "width": width,
            "height": height,
            "duration": duration,
            "caption": caption,
            "filename": (upload.filename or "")[:255],
            "created_at": _now(),
        }
        await _put_row(MEDIA_TABLE, row)
        created.append(_public_view(row, False, True))
    return {"items": created}


@router.get("")
async def list_media(
    request: Request,
    kind: str = Query("all", pattern="^(photo|video|all)$"),
    cursor: str = Query(""),
    limit: int = Query(PAGE_DEFAULT, ge=1, le=PAGE_MAX),
    owner: Any = Depends(current_owner),
):
    """Newest first. Visitors get public media only; the owner gets everything, flagged."""
    after = _decode_cursor(cursor)
    rows = await _list_rows(MEDIA_TABLE)
    albums, holders = await _album_index()
    rows.sort(key=_sort_key, reverse=True)
    items: list[dict] = []
    last: Optional[dict] = None
    more = False
    for row in rows:
        if not row.get("id"):
            continue
        if after is not None and _sort_key(row) >= after:
            continue
        if kind != "all" and row.get("kind") != kind:
            continue
        private = _private_albums_holding(str(row["id"]), albums, holders) is not None
        if private and not owner:
            continue
        if len(items) == limit:
            more = True
            break
        items.append(_public_view(row, private, owner))
        last = row
    return {"items": items, "next": _encode_cursor(last) if (more and last) else ""}


@router.get("/{media_id}")
async def get_media(media_id: str, request: Request, owner: Any = Depends(current_owner)):
    row, private = await _load_visible(request, owner, media_id)
    return _public_view(row, private, owner)


_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _ranged(data: bytes, content_type: str, range_header: Optional[str], private: bool) -> Response:
    total = len(data)
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store" if private else "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
    }
    if not range_header:
        return Response(content=data, media_type=content_type, headers=headers)
    match = _RANGE_RE.match(range_header.strip())
    if not match or (not match.group(1) and not match.group(2)):
        # Multi-range or malformed: serve the whole body, which RFC 9110 allows.
        return Response(content=data, media_type=content_type, headers=headers)
    start_s, end_s = match.groups()
    if start_s:
        start = int(start_s)
        end = min(int(end_s), total - 1) if end_s else total - 1
    else:
        length = int(end_s)
        start = max(0, total - length)
        end = total - 1
        if length == 0:
            start = total
    if start >= total or start > end:
        headers["Content-Range"] = f"bytes */{total}"
        return Response(status_code=416, headers=headers)
    headers["Content-Range"] = f"bytes {start}-{end}/{total}"
    return Response(content=data[start:end + 1], status_code=206, media_type=content_type, headers=headers)


@router.get("/{media_id}/file")
async def media_file(media_id: str, request: Request, owner: Any = Depends(current_owner)):
    """The original. Piped from the store in chunks (a <video> seeks with Range requests, answered 206) when the
    store client streams; a client that cannot is read whole and cut here."""
    row, private = await _load_visible(request, owner, media_id)
    stream = getattr(store.blobs, "stream", None)
    if row.get("blob") and callable(stream):
        out = await run_in_threadpool(stream, row["blob"], request.headers.get("range"), None,
                                      "private, no-store" if private else "public, max-age=3600")
        if out.status_code == 404:
            raise HTTPException(status_code=404, detail={"code": "not_found"})
        out.headers["X-Content-Type-Options"] = "nosniff"
        if out.status_code in (200, 206):
            out.headers["Content-Type"] = row.get("content_type") or "application/octet-stream"
        return out
    data = await _blob_get(row.get("blob") or "") if row.get("blob") else None
    if data is None:
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    return _ranged(data, row.get("content_type") or "application/octet-stream",
                   request.headers.get("range"), private)


@router.get("/{media_id}/thumb")
async def media_thumb(media_id: str, request: Request, owner: Any = Depends(current_owner)):
    row, private = await _load_visible(request, owner, media_id)
    data = await _blob_get(row["thumb"]) if row.get("thumb") else None
    if data is None:
        raise HTTPException(status_code=404, detail={"code": "no_thumbnail"})
    return _ranged(data, THUMB_TYPE, request.headers.get("range"), private)


class CaptionPatch(BaseModel):
    caption: str = Field(..., max_length=CAPTION_MAX)


@router.patch("/{media_id}", dependencies=[Depends(require_owner)])
async def patch_media(media_id: str, body: CaptionPatch):
    row = await _get_row(MEDIA_TABLE, _check_id(media_id))
    if not row:
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    row = {**row, "caption": body.caption.strip()}
    await _put_row(MEDIA_TABLE, row)
    albums, holders = await _album_index()
    private = _private_albums_holding(media_id, albums, holders) is not None
    return _public_view(row, private, True)


@router.delete("/{media_id}", dependencies=[Depends(require_owner)], status_code=204)
async def delete_media(media_id: str):
    row = await _get_row(MEDIA_TABLE, _check_id(media_id))
    if not row:
        raise HTTPException(status_code=404, detail={"code": "not_found"})
    await _delete_row(MEDIA_TABLE, media_id)
    for key in (row.get("blob"), row.get("thumb")):
        if key:
            await _blob_delete(key)
    # Drop album memberships so albums never point at a missing item.
    for item in await _list_rows(ALBUM_ITEMS_TABLE):
        if str(item.get("media_id")) != media_id:
            continue
        item_id = item.get("id") or f"{item.get('album_id')}:{media_id}"
        try:
            await _delete_row(ALBUM_ITEMS_TABLE, str(item_id))
        except Exception as exc:
            log.warning("album item cleanup failed for %s: %s", item_id, exc)
    return Response(status_code=204)
