"""James's photo and video gallery: the pictures and videos in Files, sorted into albums he makes, renames, reorders and
deletes, some of them private and locked. Mounted with the plugin at /api/plugins/hub-gallery/gallery/ (console token).

  GET    gallery                    every album (kind = all | photo | video counts what shows) and Unsorted
  GET    gallery/albums/{aid}/items the album's photos and videos (aid "unsorted" = in no album)   kind
  POST   gallery/albums             make an album                         { name, private?, pin? }
  PATCH  gallery/albums/{aid}       rename it, make it private or not, set or clear its PIN   { name?, private?, pin? }
  POST   gallery/albums/order       put the albums in this order          { order: [aid, …] }
  DELETE gallery/albums/{aid}       delete an album (its files go back to Unsorted; nothing is deleted from Files)
  POST   gallery/albums/{aid}/unlock open a locked album with its PIN      { pin } → { key, expires }
  POST   gallery/move               move files into an album              { names: [...], album: aid | "" }
  POST   gallery/ticket             a viewer ticket for the media routes  → { ticket, expires }

Every route that shows or changes what is in a locked album takes the unlock keys it was given (header
x-gallery-unlock: key,key); without the key a locked album shows its name and a lock, never its files or its count.

Private albums: hidden from everyone but James. Only his console (his login) lists them; a private album, and a file
in one, can't be shared (server/share_links.py refuses it, and a link made before it turned private stops working).
An album may also have a PIN: then even the console shows it locked until the PIN is typed (unlock keys last
UNLOCK_SECONDS, wrong PINs are throttled).

Media: <img> and <video> can't send the console token, so the viewer asks for a ticket (signed, an hour) and reads
device/g/media?t=<ticket>&name=<file> (the plugin's device routes, no console token; Range requests work, so videos
seek). The ticket names the locked albums it was unlocked for; a file in any other locked album is a 404.

The album list is one small document through the data layer (data-store@1): albums, which file is in which album, and
the signing secret (never sent anywhere). The files themselves stay in Files (server/files.py).
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Iterable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

import data_store

from .hub_files import F

router = APIRouter()
device_router = APIRouter()

FOLDER = "hub-gallery"
# Where James's hub kept its data before it was split into plugins (Dec 2026): read once, then moved here.
MOVED_FROM = "mcp-client"  # axf-not-plugin:mcp-client (an old data folder name, not a plugin reference)
DOC = "gallery.json"
SCHEMA = "mcp-gallery@1"
UNSORTED = "unsorted"
MAX_ALBUMS = 500
MAX_NAME = 80
MIN_PIN, MAX_PIN = 4, 12
UNLOCK_SECONDS = 30 * 60
TICKET_SECONDS = 60 * 60
PIN_TRIES = 5            # wrong PINs per album …
PIN_WINDOW = 10 * 60     # … in this many seconds, then it waits
PBKDF2_ROUNDS = 200_000
PHOTO = {"png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "heic", "heif"}  # no svg: it can carry script
VIDEO = {"mp4", "m4v", "webm", "mov", "ogv", "mkv"}
KINDS = ("all", "photo", "video")
MEDIA_TYPES = {"heic": "image/heic", "heif": "image/heif", "mkv": "video/x-matroska", "mov": "video/quicktime", "m4v": "video/mp4", "ogv": "video/ogg", "avif": "image/avif", "webp": "image/webp"}

_lock = threading.RLock()
_tries: dict[str, list[float]] = {}


class GalleryError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


def _now() -> float:
    return time.time()


def _iso(ts: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def media_kind(name: str) -> str | None:
    ext = name.rpartition(".")[2].lower() if "." in name else ""
    return "photo" if ext in PHOTO else "video" if ext in VIDEO else None


def media_type(name: str, fallback: str) -> str:
    return MEDIA_TYPES.get(name.rpartition(".")[2].lower(), fallback)


# ── secrets: PINs and passwords are kept as salted hashes; tickets and keys are signed ─────────────────────────────

def hash_secret(raw: str) -> dict[str, str]:
    salt = secrets.token_hex(16)
    return {"salt": salt, "hash": hashlib.pbkdf2_hmac("sha256", raw.encode("utf-8"), bytes.fromhex(salt), PBKDF2_ROUNDS).hex()}


def check_secret(raw: str, rec: Any) -> bool:
    if not isinstance(rec, dict) or not rec.get("salt") or not rec.get("hash"):
        return False
    got = hashlib.pbkdf2_hmac("sha256", str(raw).encode("utf-8"), bytes.fromhex(rec["salt"]), PBKDF2_ROUNDS).hex()
    return hmac.compare_digest(got, rec["hash"])


def throttled(key: str, failed: bool = False, tries: int = PIN_TRIES, window: int = PIN_WINDOW) -> bool:
    """True when `key` already failed `tries` times inside `window`; failed=True records one more failure."""
    now = _now()
    with _lock:
        recent = [t for t in _tries.get(key, []) if t > now - window]
        if failed:
            recent.append(now)
        _tries[key] = recent
        return len(recent) > tries if failed else len(recent) >= tries


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode("ascii").rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(payload: dict[str, Any]) -> str:
    body = _b64(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    mac = _b64(hmac.new(_secret(), body.encode("ascii"), hashlib.sha256).digest()[:24])
    return f"{body}.{mac}"


def unsign(token: Any) -> dict[str, Any] | None:
    """The payload of a token this console signed and whose `exp` is still ahead, else None."""
    if not isinstance(token, str) or token.count(".") != 1 or len(token) > 4000:
        return None
    body, mac = token.split(".")
    want = _b64(hmac.new(_secret(), body.encode("ascii"), hashlib.sha256).digest()[:24])
    if not hmac.compare_digest(mac, want):
        return None
    try:
        p = json.loads(_unb64(body))
    except (ValueError, json.JSONDecodeError):
        return None
    return p if isinstance(p, dict) and isinstance(p.get("exp"), (int, float)) and p["exp"] > _now() else None


# ── the document ───────────────────────────────────────────────────────────────────────────────────────────────────

def _load() -> dict[str, Any]:
    d = data_store.plugin(FOLDER).read_json_moved(DOC, {}, MOVED_FROM)
    d = d if isinstance(d, dict) else {}
    d["albums"] = [a for a in d.get("albums") or [] if isinstance(a, dict) and a.get("id")]
    d["placed"] = {k: v for k, v in (d.get("placed") or {}).items() if isinstance(k, str) and isinstance(v, str)}
    return d


def _save(d: dict[str, Any]) -> None:
    ids = {a["id"] for a in d["albums"]}
    placed = {k: v for k, v in d["placed"].items() if v in ids}
    data_store.plugin(FOLDER).write_json(DOC, {"$axf": SCHEMA, "albums": d["albums"], "placed": placed, "secret": d.get("secret") or secrets.token_hex(32)})


def _secret() -> bytes:
    with _lock:
        d = _load()
        if not d.get("secret"):
            d["secret"] = secrets.token_hex(32)
            _save(d)
        return bytes.fromhex(d["secret"])


def _album(d: dict[str, Any], aid: str) -> dict[str, Any]:
    a = next((x for x in d["albums"] if x["id"] == aid), None)
    if not a:
        raise GalleryError(404, "No such album.")
    return a


def _name(raw: Any) -> str:
    s = " ".join(str(raw or "").split())
    if not s:
        raise GalleryError(400, "The album needs a name.")
    if len(s) > MAX_NAME:
        raise GalleryError(400, f"The album name is too long (at most {MAX_NAME} characters).")
    return s


def _pin(raw: Any) -> str:
    s = str(raw or "").strip()
    if not (s.isdigit() and MIN_PIN <= len(s) <= MAX_PIN):
        raise GalleryError(400, f"A PIN is {MIN_PIN} to {MAX_PIN} digits.")
    return s


def locked(a: dict[str, Any], unlocked: set[str]) -> bool:
    return bool(a.get("private") and a.get("pin") and a["id"] not in unlocked)


def unlocked_from(keys: Iterable[str]) -> set[str]:
    out: set[str] = set()
    for k in keys:
        p = unsign(k.strip())
        if p and isinstance(p.get("u"), str):
            out.add(p["u"])
    return out


def unlock_header(request: Request) -> set[str]:
    return unlocked_from(x for x in request.headers.get("x-gallery-unlock", "").split(",") if x.strip())


# ── what is in the gallery ─────────────────────────────────────────────────────────────────────────────────────────

def media_rows() -> list[dict[str, Any]]:
    """Every photo and video in Files, newest first, with its kind."""
    return [{**r, "kind": k, "type": media_type(r["name"], r["type"])} for r in F.store().list("", "newest") if (k := media_kind(r["name"]))]


def album_of(name: str) -> dict[str, Any] | None:
    d = _load()
    aid = d["placed"].get(name)
    return next((a for a in d["albums"] if a["id"] == aid), None) if aid else None


def is_private(name: str) -> bool:
    a = album_of(name)
    return bool(a and a.get("private"))


def album_names(aid: str) -> list[str]:
    """The photos and videos in an album now (what an album share link may show)."""
    d = _load()
    return [r["name"] for r in media_rows() if d["placed"].get(r["name"]) == aid]


def _public(a: dict[str, Any], rows: list[dict[str, Any]], unlocked: set[str], placed: dict[str, str]) -> dict[str, Any]:
    base = {"id": a["id"], "name": a["name"], "private": bool(a.get("private")), "hasPin": bool(a.get("pin")), "created": a.get("created", "")}
    if locked(a, unlocked):
        return {**base, "locked": True, "count": None, "photos": None, "videos": None, "cover": None}
    mine = [r for r in rows if placed.get(r["name"]) == a["id"]]
    cover = next((r["name"] for r in mine if r["kind"] == "photo"), mine[0]["name"] if mine else None)
    return {**base, "locked": False, "count": len(mine), "photos": sum(r["kind"] == "photo" for r in mine),
            "videos": sum(r["kind"] == "video" for r in mine), "cover": cover}


def overview(unlocked: set[str], kind: str = "all") -> dict[str, Any]:
    if kind not in KINDS:
        raise GalleryError(400, f"kind is one of: {', '.join(KINDS)}.")
    d = _load()
    rows = [r for r in media_rows() if kind == "all" or r["kind"] == kind]
    ids = {a["id"] for a in d["albums"]}
    loose = [r for r in rows if d["placed"].get(r["name"]) not in ids]
    albums = [_public(a, rows, unlocked, d["placed"]) for a in d["albums"]]
    return {"albums": albums, "unsorted": {"id": UNSORTED, "name": "Unsorted", "count": len(loose), "photos": sum(r["kind"] == "photo" for r in loose),
            "videos": sum(r["kind"] == "video" for r in loose), "cover": next((r["name"] for r in loose if r["kind"] == "photo"), None)}, "kinds": list(KINDS)}


def items(aid: str, unlocked: set[str], kind: str = "all") -> dict[str, Any]:
    if kind not in KINDS:
        raise GalleryError(400, f"kind is one of: {', '.join(KINDS)}.")
    d = _load()
    ids = {a["id"] for a in d["albums"]}
    rows = [r for r in media_rows() if kind == "all" or r["kind"] == kind]
    if aid == UNSORTED:
        return {"album": {"id": UNSORTED, "name": "Unsorted", "private": False, "hasPin": False, "locked": False}, "items": [r for r in rows if d["placed"].get(r["name"]) not in ids]}
    a = _album(d, aid)
    if locked(a, unlocked):
        raise GalleryError(403, f"{a['name']} is locked. Type its PIN to open it.")
    return {"album": _public(a, rows, unlocked, d["placed"]), "items": [r for r in rows if d["placed"].get(r["name"]) == aid]}


# ── changing it ────────────────────────────────────────────────────────────────────────────────────────────────────

def create(name: Any, private: bool = False, pin: Any = "") -> dict[str, Any]:
    n = _name(name)
    with _lock:
        d = _load()
        if len(d["albums"]) >= MAX_ALBUMS:
            raise GalleryError(400, f"At most {MAX_ALBUMS} albums.")
        if any(a["name"].lower() == n.lower() for a in d["albums"]):
            raise GalleryError(409, f"There is already an album called {n}.")
        a: dict[str, Any] = {"id": secrets.token_hex(6), "name": n, "private": bool(private), "created": _iso(_now())}
        if pin:
            if not private:
                raise GalleryError(400, "Only a private album has a PIN.")
            a["pin"] = hash_secret(_pin(pin))
        d["albums"].append(a)
        _save(d)
    return _public(a, [], {a["id"]}, {})


def update(aid: str, unlocked: set[str], name: Any = None, private: Any = None, pin: Any = None) -> dict[str, Any]:
    """pin: None keeps it, "" clears it, digits set it. Changing what locks a locked album needs it unlocked."""
    with _lock:
        d = _load()
        a = _album(d, aid)
        if (private is not None or pin is not None) and locked(a, unlocked):
            raise GalleryError(403, f"{a['name']} is locked. Type its PIN before changing its lock.")
        if name is not None:
            n = _name(name)
            if any(x["name"].lower() == n.lower() and x["id"] != aid for x in d["albums"]):
                raise GalleryError(409, f"There is already an album called {n}.")
            a["name"] = n
        if private is not None:
            a["private"] = bool(private)
            if not a["private"]:
                a.pop("pin", None)
        if pin is not None:
            if pin == "":
                a.pop("pin", None)
            else:
                if not a.get("private"):
                    raise GalleryError(400, "Only a private album has a PIN.")
                a["pin"] = hash_secret(_pin(pin))
        _save(d)
        return _public(a, media_rows(), unlocked | {aid}, d["placed"])


def reorder(order: Any) -> list[str]:
    with _lock:
        d = _load()
        ids = [a["id"] for a in d["albums"]]
        if not isinstance(order, list) or sorted(map(str, order)) != sorted(ids):
            raise GalleryError(400, "The order lists every album once.")
        by = {a["id"]: a for a in d["albums"]}
        d["albums"] = [by[str(i)] for i in order]
        _save(d)
        return [a["id"] for a in d["albums"]]


def delete(aid: str, unlocked: set[str]) -> dict[str, Any]:
    with _lock:
        d = _load()
        a = _album(d, aid)
        if locked(a, unlocked):
            raise GalleryError(403, f"{a['name']} is locked. Type its PIN before deleting it.")
        moved = [k for k, v in d["placed"].items() if v == aid]
        d["albums"] = [x for x in d["albums"] if x["id"] != aid]
        for k in moved:
            d["placed"].pop(k, None)
        _save(d)
        return {"deleted": aid, "name": a["name"], "unsorted": len(moved)}


def unlock(aid: str, pin: Any) -> dict[str, Any]:
    d = _load()
    a = _album(d, aid)
    if not (a.get("private") and a.get("pin")):
        return {"key": sign({"u": aid, "exp": int(_now()) + UNLOCK_SECONDS}), "expires": _iso(_now() + UNLOCK_SECONDS)}
    if throttled(f"pin:{aid}"):
        raise GalleryError(429, "Too many wrong PINs. Wait a few minutes and try again.")
    if not check_secret(str(pin or "").strip(), a["pin"]):
        throttled(f"pin:{aid}", failed=True)
        raise GalleryError(403, "That PIN isn't right.")
    exp = int(_now()) + UNLOCK_SECONDS
    return {"key": sign({"u": aid, "exp": exp}), "expires": _iso(exp)}


def move(names: Any, to: Any, unlocked: set[str]) -> dict[str, Any]:
    if not isinstance(names, list) or not names:
        raise GalleryError(400, "Name the files to move.")
    target = str(to or "")
    with _lock:
        d = _load()
        dest = None if target in ("", UNSORTED) else _album(d, target)
        known = {r["name"] for r in media_rows()}
        by = {a["id"]: a for a in d["albums"]}
        clean: list[str] = []
        for raw in names:
            n = F.clean_name(raw) if isinstance(raw, str) else ""
            if n not in known:
                raise GalleryError(404, f"No photo or video {raw}.")
            src = by.get(d["placed"].get(n, ""))
            if src and locked(src, unlocked):
                raise GalleryError(403, f"{src['name']} is locked. Type its PIN before moving files out of it.")
            clean.append(n)
        for n in clean:
            if dest:
                d["placed"][n] = dest["id"]
            else:
                d["placed"].pop(n, None)
        _save(d)
    return {"moved": len(names), "album": dest["id"] if dest else UNSORTED, "albumName": dest["name"] if dest else "Unsorted"}


def ticket(unlocked: set[str]) -> dict[str, Any]:
    exp = int(_now()) + TICKET_SECONDS
    return {"ticket": sign({"g": 1, "u": sorted(unlocked), "exp": exp}), "expires": _iso(exp)}


def media_for_ticket(t: Any, name: Any) -> tuple[Path, dict[str, Any]]:
    """The file a console viewer ticket may show, or a 404 (a bad ticket, not a photo or video, or locked)."""
    p = unsign(t)
    if not p or p.get("g") != 1:
        raise GalleryError(404, "Not found.")
    try:
        path, row = F.store().get(name)
    except F.FilesError:
        raise GalleryError(404, "Not found.") from None
    if not media_kind(row["name"]):
        raise GalleryError(404, "Not found.")
    a = album_of(row["name"])
    if a and locked(a, set(p.get("u") or [])):
        raise GalleryError(404, "Not found.")
    return path, row


def media_response(path: Path, row: dict[str, Any], download: bool = False, cache: bool = True) -> FileResponse:
    """The file itself (Range requests work, so videos seek); never sniffed as a page, never framed into one."""
    headers = {"x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
               "cache-control": "private, max-age=300" if cache else "no-store", "referrer-policy": "no-referrer"}
    return FileResponse(path, media_type=media_type(row["name"], row["type"]), filename=row["name"],
                        content_disposition_type="attachment" if download else "inline", headers=headers)


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async def _call(fn, *args: Any) -> Any:
    try:
        return await run_in_threadpool(fn, *args)
    except GalleryError as e:
        raise HTTPException(e.status, e.message) from None
    except F.FilesError as e:
        raise HTTPException(e.status, e.message) from None


@router.get("/gallery")
async def get_gallery(request: Request, kind: str = "all") -> dict[str, Any]:
    return await _call(overview, unlock_header(request), kind)


@router.get("/gallery/albums/{aid}/items")
async def get_items(aid: str, request: Request, kind: str = "all") -> dict[str, Any]:
    return await _call(items, aid, unlock_header(request), kind)


class AlbumIn(BaseModel):
    name: str
    private: bool = False
    pin: str = ""


@router.post("/gallery/albums")
async def post_album(body: AlbumIn) -> dict[str, Any]:
    return {"album": await _call(create, body.name, body.private, body.pin)}


class AlbumPatch(BaseModel):
    name: str | None = None
    private: bool | None = None
    pin: str | None = None


@router.patch("/gallery/albums/{aid}")
async def patch_album(aid: str, body: AlbumPatch, request: Request) -> dict[str, Any]:
    return {"album": await _call(update, aid, unlock_header(request), body.name, body.private, body.pin)}


class OrderIn(BaseModel):
    order: list[str]


@router.post("/gallery/albums/order")
async def post_order(body: OrderIn) -> dict[str, Any]:
    return {"order": await _call(reorder, body.order)}


@router.delete("/gallery/albums/{aid}")
async def delete_album(aid: str, request: Request) -> dict[str, Any]:
    return await _call(delete, aid, unlock_header(request))


class PinIn(BaseModel):
    pin: str = ""


@router.post("/gallery/albums/{aid}/unlock")
async def post_unlock(aid: str, body: PinIn) -> dict[str, Any]:
    return await _call(unlock, aid, body.pin)


class MoveIn(BaseModel):
    names: list[str]
    album: str = ""


@router.post("/gallery/move")
async def post_move(body: MoveIn, request: Request) -> dict[str, Any]:
    return await _call(move, body.names, body.album, unlock_header(request))


@router.post("/gallery/ticket")
async def post_ticket(request: Request) -> dict[str, Any]:
    return await _call(ticket, unlock_header(request))


@device_router.get("/g/media")
async def ticket_media(t: str = "", name: str = "", dl: bool = False) -> FileResponse:
    path, row = await _call(media_for_ticket, t, name)
    return media_response(path, row, dl)
