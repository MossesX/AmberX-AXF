"""Private albums and share links for X Gallery (xgallery@1, "Privacy and share links" and "Shared albums").

Owner routes
  GET    /api/albums/{id}/privacy                      xg-privacy@1
  PUT    /api/albums/{id}/privacy                      { private?, password? } -> xg-privacy@1
  POST   /api/albums/{id}/privacy/shares               { label? } -> 201 xg-share@1 (one more link)
  DELETE /api/albums/{id}/privacy/shares/{shareId}     revokes that link -> 204
  GET    /api/albums/{id}/share                        the album's current link: xg-album-share@1
  POST   /api/albums/{id}/share                        { label?, password? } the current link, made when there is none
  DELETE /api/albums/{id}/share                        revoke every live link and rotate to a new one (?rotate=0: revoke only)

Visitor routes
  GET    /api/shared/{token}                           xg-shared@1: the album title and whether a password is needed
  POST   /api/shared/{token}/unlock                    { password } -> xg-shared@1 (open) and the unlock cookie

For the album and media routes: `share_allows(request, album_id)` is True when the request carries a live share
token for that album (`?share=<token>`) and, for an album with a password, a valid unlock cookie for that share.

Tokens. A share row keeps a 128-bit nonce, never the token. The token is `<shareId>.<mac>`: `mac` is the full
HMAC-SHA-256 of `shareId:nonce` under the share secret, base64url (32 unguessable bytes, 43 characters). The server can
remake it, so the owner can copy a link again, while a copy of the database opens nothing. Tokens are compared in
constant time. The row's `token` column holds a SHA-256 fingerprint of the token (unique, useless to an attacker).

Passwords. An album password is stored on the album row as an argon2id hash (bcrypt over SHA-256 when argon2-cffi is
not installed), never returned. `password_set_at` changes with every new or removed password; an unlock cookie is
bound to it, so changing the password voids every unlock.

Unlock cookie. `xg_unlock_<shareId>`: HMAC-signed `{sid, aid, pset, exp}`, 24 hours, HttpOnly, SameSite=Lax, Secure
over https, path /api. It opens that share's album and nothing else.

Secrets come from the environment only: XGALLERY_SHARE_SECRET, else one derived from XGALLERY_SECRET.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .. import store
from ..deps import current_owner, require_owner

log = logging.getLogger("xgallery.share")

router = APIRouter(tags=["share"])

ALBUMS_TABLE = "xg_albums"
ITEMS_TABLE = "xg_album_items"
MEDIA_TABLE = "xg_media"
POST_MEDIA_TABLE = "xg_post_media"
SHARES_TABLE = "xg_shares"

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
TOKEN_RE = re.compile(r"^(s_[a-z0-9]{12})\.([A-Za-z0-9_-]{43})$")
PASSWORD_MIN, PASSWORD_MAX = 4, 128
LABEL_MAX = 80
LIVE_SHARES_MAX = 50
UNLOCK_TTL = 24 * 3600
UNLOCK_COOKIE = "xg_unlock_"
LAST_USED_EVERY = 3600
PUBLIC_URL_ENV = "XGALLERY_PUBLIC_URL"
DEFAULT_PUBLIC_URL = "https://xgallery.amberxai.com"
GRANT_HEADERS = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex"}


# --------------------------------------------------------------------------- small helpers


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _error(status: int, code: str, message: str, headers: Optional[dict] = None, **more: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **more}, headers=headers)


def _not_found() -> HTTPException:
    return _error(404, "not_found", "Not found")


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _get(name: str, row_id: str) -> Optional[dict]:
    row = store.table(name).get(row_id)
    return row if isinstance(row, dict) else None


def _list(name: str, prefix: str = "") -> list[dict]:
    t = store.table(name)
    rows = t.list(prefix) if prefix else t.list()
    return [r for r in rows or [] if isinstance(r, dict)]


def _put(name: str, row_id: str, row: dict) -> None:
    store.table(name).put(row_id, row)


def _field(row: dict, snake: str, camel: str) -> Any:
    return row.get(snake, row.get(camel))


def _json(payload: dict, status: int = 200, grant: bool = False) -> JSONResponse:
    headers = dict(GRANT_HEADERS) if grant else {"Cache-Control": "no-store"}
    return JSONResponse(payload, status_code=status, headers=headers)


def _check_origin(request: Request) -> None:
    """Writes must come from this origin (Origin, or Referer when Origin is absent). A request carrying neither is
    not a browser's cross-site write and passes: cookies are SameSite=Lax as well."""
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


# --------------------------------------------------------------------------- secrets and tokens


def _share_secret() -> bytes:
    own = os.environ.get("XGALLERY_SHARE_SECRET", "")
    if len(own) >= 16:
        return own.encode("utf-8")
    base = os.environ.get("XGALLERY_SECRET", "")
    if len(base) >= 16:
        return hmac.new(base.encode("utf-8"), b"xgallery share links", hashlib.sha256).digest()
    raise _error(503, "not_configured", "Share links are not set up on this server")


def _mac(share_id: str, nonce: str) -> str:
    return _b64(hmac.new(_share_secret(), f"{share_id}:{nonce}".encode("utf-8"), hashlib.sha256).digest())


def make_token(share: dict) -> str:
    return f"{share['id']}.{_mac(str(share['id']), str(share.get('nonce') or ''))}"


def _fingerprint(token: str) -> str:
    return "sha256:" + hashlib.sha256(token.encode("utf-8")).hexdigest()


def _new_share_id() -> str:
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    return "s_" + "".join(secrets.choice(alphabet) for _ in range(12))


def _revoked(share: dict) -> bool:
    return bool(share.get("revoked") or _field(share, "revoked_at", "revokedAt"))


def resolve(token: str) -> Optional[tuple[dict, dict]]:
    """(share, album) for a live token, else None: malformed, unknown, forged, revoked, or its album gone."""
    m = TOKEN_RE.match(token or "")
    if not m:
        return None
    share = _get(SHARES_TABLE, m.group(1))
    if not share or _revoked(share):
        return None
    if not hmac.compare_digest(m.group(2).encode("ascii"), _mac(m.group(1), str(share.get("nonce") or "")).encode("ascii")):
        return None
    album_id = str(_field(share, "album_id", "albumId") or "")
    album = _get(ALBUMS_TABLE, album_id) if ID_RE.match(album_id) else None
    if not album:
        return None
    return share, album


def _touch(share: dict) -> None:
    """Record use at most once an hour; never fails the read."""
    last = _field(share, "last_used_at", "lastUsedAt")
    try:
        if last and datetime.fromisoformat(str(last).replace("Z", "+00:00")) > datetime.now(timezone.utc) - timedelta(seconds=LAST_USED_EVERY):
            return
        _put(SHARES_TABLE, str(share["id"]), {**share, "last_used_at": _now()})
    except Exception as exc:  # a usage stamp is not worth an error
        log.warning("share %s: last-used not recorded: %s", share.get("id"), exc)


# --------------------------------------------------------------------------- album passwords


try:  # argon2id when the library is there; bcrypt (over SHA-256, so long passwords are not cut at 72 bytes) otherwise
    from argon2 import PasswordHasher as _Argon2
    from argon2.exceptions import Argon2Error as _Argon2Error

    _argon2: Any = _Argon2()
except ImportError:  # pragma: no cover - depends on the environment
    _argon2 = None
    _Argon2Error = Exception

try:
    import bcrypt as _bcrypt
except ImportError:  # pragma: no cover
    _bcrypt = None


def _prehash(password: str) -> bytes:
    return base64.b64encode(hashlib.sha256(password.encode("utf-8")).digest())


def hash_password(password: str) -> str:
    if _argon2 is not None:
        return _argon2.hash(password)
    if _bcrypt is not None:
        return "bcrypt-sha256$" + _bcrypt.hashpw(_prehash(password), _bcrypt.gensalt(12)).decode("ascii")
    raise _error(503, "not_configured", "No password hashing library is installed on this server")


def verify_password(password: str, stored: str) -> bool:
    """Constant-time check against a stored hash. A malformed or unknown hash matches nothing."""
    if not stored or not isinstance(password, str):
        return False
    try:
        if stored.startswith("$argon2") and _argon2 is not None:
            return bool(_argon2.verify(stored, password))
        if stored.startswith("bcrypt-sha256$") and _bcrypt is not None:
            return bool(_bcrypt.checkpw(_prehash(password), stored.split("$", 1)[1].encode("ascii")))
    except (_Argon2Error, ValueError, TypeError):
        return False
    return False


def _password_hash(album: dict) -> str:
    return str(_field(album, "password_hash", "passwordHash") or "")


def _needs_password(album: dict) -> bool:
    return bool(album.get("private")) and bool(_password_hash(album))


# --------------------------------------------------------------------------- unlock cookie


def _cookie_name(share_id: str) -> str:
    return UNLOCK_COOKIE + share_id


def _sign_unlock(share_id: str, album_id: str, password_set_at: str) -> str:
    body = _b64(json.dumps({"k": "unlock", "sid": share_id, "aid": album_id, "pset": password_set_at,
                            "exp": int(time.time()) + UNLOCK_TTL}, separators=(",", ":")).encode("utf-8"))
    return f"{body}.{_b64(hmac.new(_share_secret(), body.encode('ascii'), hashlib.sha256).digest())}"


def _unlocked(request: Request, share: dict, album: dict) -> bool:
    raw = request.cookies.get(_cookie_name(str(share["id"]))) or ""
    if raw.count(".") != 1:
        return False
    body, mac = raw.split(".")
    try:
        if not hmac.compare_digest(_unb64(mac), hmac.new(_share_secret(), body.encode("ascii"), hashlib.sha256).digest()):
            return False
        payload = json.loads(_unb64(body))
    except (ValueError, UnicodeError):
        return False
    return (isinstance(payload, dict) and payload.get("k") == "unlock" and payload.get("sid") == share["id"]
            and payload.get("aid") == album["id"] and payload.get("pset") == str(_field(album, "password_set_at", "passwordSetAt") or "")
            and isinstance(payload.get("exp"), int) and payload["exp"] > time.time())


def _set_unlock_cookie(request: Request, response: Response, share: dict, album: dict) -> None:
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"
    value = _sign_unlock(str(share["id"]), str(album["id"]), str(_field(album, "password_set_at", "passwordSetAt") or ""))
    response.set_cookie(_cookie_name(str(share["id"])), value, max_age=UNLOCK_TTL, httponly=True, samesite="lax",
                        secure=secure, path="/api")


# --------------------------------------------------------------------------- the grant check


def _request_token(request: Request) -> str:
    return request.query_params.get("share") or request.headers.get("x-xg-share") or ""


def share_allows(request: Request, album_id: str) -> bool:
    """True when the request holds a grant for `album_id`: a live share token for that album and, when the album has
    a password, a valid unlock cookie for that share. A token for another album opens nothing (False). A live token
    for this album without the unlock it needs raises 401 `locked`, so the screen can ask for the password."""
    token = _request_token(request)
    if not token:
        return False
    found = resolve(token)
    if not found:
        return False
    share, album = found
    if album.get("id") != album_id:
        return False
    if _needs_password(album) and not _unlocked(request, share, album):
        raise _error(401, "locked", "This album needs its password")
    _touch(share)
    return True


# --------------------------------------------------------------------------- frames


def _base_url() -> str:
    configured = os.environ.get(PUBLIC_URL_ENV, "").strip().rstrip("/")
    return configured or DEFAULT_PUBLIC_URL


def _share_view(request: Request, share: dict) -> dict:
    live = not _revoked(share)
    token = make_token(share) if live else ""
    return {
        "$axf": "xg-share@1",
        "id": share["id"],
        "albumId": _field(share, "album_id", "albumId"),
        "label": share.get("label") or "",
        "token": token,
        "url": f"{_base_url()}/s/{token}" if token else "",
        "revoked": not live,
        "createdAt": _field(share, "created_at", "createdAt"),
        "revokedAt": _field(share, "revoked_at", "revokedAt"),
        "lastUsedAt": _field(share, "last_used_at", "lastUsedAt"),
    }


def _album_shares(album_id: str) -> list[dict]:
    """Every share row of the album, newest first."""
    rows = [s for s in _list(SHARES_TABLE) if str(_field(s, "album_id", "albumId") or "") == album_id and s.get("id")]
    return sorted(rows, key=lambda s: (str(_field(s, "created_at", "createdAt") or ""), str(s["id"])), reverse=True)


def _privacy_view(request: Request, album: dict, hidden_posts: int = 0) -> dict:
    return {
        "$axf": "xg-privacy@1",
        "albumId": album["id"],
        "private": bool(album.get("private")),
        "hasPassword": bool(_password_hash(album)),
        "passwordSetAt": _field(album, "password_set_at", "passwordSetAt"),
        "shares": [_share_view(request, s) for s in _album_shares(str(album["id"]))],
        "hiddenPosts": hidden_posts,
    }


def _current_view(request: Request, album: dict) -> dict:
    """The single-link view: the newest live share, else the newest revoked one, else none."""
    shares = _album_shares(str(album["id"]))
    current = next((s for s in shares if not _revoked(s)), shares[0] if shares else None)
    view = _share_view(request, current) if current else None
    return {
        "$axf": "xg-album-share@1",
        "albumId": album["id"],
        "private": bool(album.get("private")),
        "hasPassword": bool(_password_hash(album)),
        "link": view["url"] if view else "",
        "token": view["token"] if view else "",
        "revoked": bool(view and view["revoked"]),
        "share": view,
        "liveCount": sum(1 for s in shares if not _revoked(s)),
    }


def _media_ref(row: dict, token: str) -> dict:
    mid = row["id"]
    suffix = f"?share={quote(token, safe='')}"
    return {
        "id": mid,
        "kind": row.get("kind"),
        "width": row.get("width"),
        "height": row.get("height"),
        "url": f"/api/media/{mid}/file{suffix}",
        "thumbUrl": f"/api/media/{mid}/thumb{suffix}" if row.get("thumb") else None,
    }


def _shared_view(album: dict, token: str, open_: bool) -> dict:
    if not open_:
        return {"$axf": "xg-shared@1", "state": "locked", "needsPassword": True, "album": {"title": album.get("title") or ""}}
    items = [r for r in _list(ITEMS_TABLE, f"{album['id']}/") if str(_field(r, "album_id", "albumId")) == album["id"]]
    items.sort(key=lambda r: (r.get("position") if isinstance(r.get("position"), int) else 0, str(_field(r, "added_at", "addedAt") or "")))
    held = [str(_field(r, "media_id", "mediaId")) for r in items]
    cover_id = _field(album, "cover_media_id", "coverMediaId")
    cover = None
    for mid in ([cover_id] if cover_id in held else []) + held[:5]:
        media = _get(MEDIA_TABLE, mid) if ID_RE.match(mid or "") else None
        if media and media.get("status") in (None, "", "ready"):
            cover = _media_ref(media, token)
            break
    return {
        "$axf": "xg-shared@1",
        "state": "open",
        "needsPassword": _needs_password(album),
        "album": {
            "id": album["id"],
            "title": album.get("title") or "",
            "description": album.get("description") or "",
            "cover": cover,
            "photoCount": sum(1 for r in items if r.get("kind") == "photo"),
            "videoCount": sum(1 for r in items if r.get("kind") == "video"),
        },
    }


# --------------------------------------------------------------------------- owner: privacy


def _load_album(album_id: str) -> dict:
    if not ID_RE.match(album_id or ""):
        raise _not_found()
    album = _get(ALBUMS_TABLE, album_id)
    if not album:
        raise _not_found()
    return album


def _object(body: Any) -> dict:
    if body is None:
        return {}
    if not isinstance(body, dict):
        raise _error(400, "invalid", "Expected a JSON object")
    return body


def _label(body: dict) -> str:
    label = body.get("label", "")
    if label is None:
        return ""
    if not isinstance(label, str):
        raise _error(400, "invalid", "label must be text", field="label")
    label = label.strip()
    if len(label) > LABEL_MAX:
        raise _error(400, "invalid", f"label is at most {LABEL_MAX} characters", field="label")
    return label


def _apply_password(album: dict, body: dict) -> bool:
    """Set or remove the album password from `body["password"]` (absent: unchanged). True when it changed."""
    if "password" not in body:
        return False
    password = body["password"]
    if password is None:
        changed = bool(_password_hash(album))
        album.pop("passwordHash", None)
        album["password_hash"] = None
    else:
        if not isinstance(password, str) or not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
            raise _error(400, "invalid", f"The password is {PASSWORD_MIN} to {PASSWORD_MAX} characters", field="password")
        if not album.get("private"):
            raise _error(409, "not_private", "Make the album private before giving it a password", field="password")
        album.pop("passwordHash", None)
        album["password_hash"] = hash_password(password)
        changed = True
    if changed:
        album["password_set_at"] = _now()  # voids every unlock cookie made before
    return changed


def _create_share(album: dict, label: str = "") -> dict:
    if sum(1 for s in _album_shares(str(album["id"])) if not _revoked(s)) >= LIVE_SHARES_MAX:
        raise _error(422, "limit_reached", f"An album has at most {LIVE_SHARES_MAX} live links")
    share = {"id": _new_share_id(), "album_id": album["id"], "nonce": secrets.token_urlsafe(16), "label": label,
             "revoked": False, "created_at": _now(), "revoked_at": None, "last_used_at": None}
    share["token"] = _fingerprint(make_token(share))
    _put(SHARES_TABLE, share["id"], share)
    return share


def _revoke(share: dict) -> None:
    if not _revoked(share):
        _put(SHARES_TABLE, str(share["id"]), {**share, "revoked": True, "revoked_at": _now()})


def _posts_using(album_id: str) -> int:
    """How many posts attach media of this album: the posts that leave the feed while it is private."""
    held = {str(_field(r, "media_id", "mediaId")) for r in _list(ITEMS_TABLE, f"{album_id}/")}
    if not held:
        return 0
    return len({str(_field(r, "post_id", "postId")) for r in _list(POST_MEDIA_TABLE) if str(_field(r, "media_id", "mediaId")) in held})


@router.get("/api/albums/{album_id}/privacy")
def get_privacy(album_id: str, request: Request, owner: Any = Depends(require_owner)):
    return _json(_privacy_view(request, _load_album(album_id)))


@router.put("/api/albums/{album_id}/privacy")
def put_privacy(album_id: str, request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _check_origin(request)
    body = _object(body)
    album = _load_album(album_id)
    was_private = bool(album.get("private"))
    if "private" in body:
        if not isinstance(body["private"], bool):
            raise _error(400, "invalid", "private must be true or false", field="private")
        album["private"] = body["private"]
    changed = _apply_password(album, body) or was_private != bool(album.get("private"))
    if changed:
        album["updated_at"] = _now()
        _put(ALBUMS_TABLE, album_id, album)
    if album.get("private") and not any(not _revoked(s) for s in _album_shares(album_id)):
        _create_share(album)  # a private album always has a link to give out
    hidden = _posts_using(album_id) if album.get("private") and not was_private else 0
    return _json(_privacy_view(request, album, hidden))


@router.post("/api/albums/{album_id}/privacy/shares")
def add_share(album_id: str, request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    _check_origin(request)
    body = _object(body)
    album = _load_album(album_id)
    if not album.get("private"):
        raise _error(409, "not_private", "Only a private album has share links")
    return _json(_share_view(request, _create_share(album, _label(body))), status=201)


@router.delete("/api/albums/{album_id}/privacy/shares/{share_id}")
def revoke_share(album_id: str, share_id: str, request: Request, owner: Any = Depends(require_owner)):
    _check_origin(request)
    _load_album(album_id)
    share = _get(SHARES_TABLE, share_id) if ID_RE.match(share_id or "") else None
    if not share or str(_field(share, "album_id", "albumId")) != album_id:
        raise _not_found()
    _revoke(share)
    return Response(status_code=204)


# --------------------------------------------------------------------------- owner: the album's current link


@router.get("/api/albums/{album_id}/share")
def get_share(album_id: str, request: Request, owner: Any = Depends(require_owner)):
    return _json(_current_view(request, _load_album(album_id)))


@router.post("/api/albums/{album_id}/share")
def make_share(album_id: str, request: Request, body: Any = Body(None), owner: Any = Depends(require_owner)):
    """The album's current link, made when it has none; `password` sets (a string) or removes (null) the password."""
    _check_origin(request)
    body = _object(body)
    album = _load_album(album_id)
    if not album.get("private"):
        raise _error(409, "not_private", "Make the album private before sharing it with a link")
    label = _label(body)
    if _apply_password(album, body):
        album["updated_at"] = _now()
        _put(ALBUMS_TABLE, album_id, album)
    created = False
    if not any(not _revoked(s) for s in _album_shares(album_id)):
        _create_share(album, label)
        created = True
    return _json(_current_view(request, album), status=201 if created else 200)


@router.delete("/api/albums/{album_id}/share")
def rotate_share(album_id: str, request: Request, owner: Any = Depends(require_owner)):
    """Revoke every live link of the album; then (unless `?rotate=0`, or the album is public) make a fresh one."""
    _check_origin(request)
    album = _load_album(album_id)
    for share in _album_shares(album_id):
        _revoke(share)
    if request.query_params.get("rotate", "1") not in ("0", "false") and album.get("private"):
        _create_share(album)
    return _json(_current_view(request, album))


# --------------------------------------------------------------------------- visitors: the private link


class UnlockLimiter:
    """Failed unlocks in a sliding window: per share and address, per share across all addresses (holds when
    addresses rotate), and per address across all shares. In memory: one server process serves the gallery."""

    PER_CLIENT, PER_SHARE, PER_ADDRESS, WINDOW = 5, 50, 20, 15 * 60
    MAX_KEYS = 20_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[tuple, deque] = {}

    def _keys(self, share_id: str, address: str) -> list[tuple[tuple, int]]:
        return [(("c", share_id, address), self.PER_CLIENT), (("s", share_id), self.PER_SHARE), (("a", address), self.PER_ADDRESS)]

    def retry_after(self, share_id: str, address: str, now: Optional[float] = None) -> float:
        """Seconds before the next try is allowed; 0 when it may try now."""
        now = time.monotonic() if now is None else now
        wait = 0.0
        with self._lock:
            for key, cap in self._keys(share_id, address):
                hits = self._hits.get(key)
                if not hits:
                    continue
                while hits and hits[0] <= now - self.WINDOW:
                    hits.popleft()
                if len(hits) >= cap:
                    wait = max(wait, hits[0] + self.WINDOW - now)
        return wait

    def fail(self, share_id: str, address: str, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            if len(self._hits) >= self.MAX_KEYS:
                for key in [k for k, h in self._hits.items() if not h or h[-1] <= now - self.WINDOW]:
                    del self._hits[key]
            for key, _cap in self._keys(share_id, address):
                self._hits.setdefault(key, deque()).append(now)

    def clear(self, share_id: str, address: str) -> None:
        with self._lock:
            self._hits.pop(("c", share_id, address), None)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = UnlockLimiter()


def _resolve_or_404(token: str) -> tuple[dict, dict]:
    found = resolve(token)
    if not found:
        raise _not_found()
    return found


@router.get("/api/shared/{token}")
def shared(token: str, request: Request):
    share, album = _resolve_or_404(token)
    open_ = not _needs_password(album) or _unlocked(request, share, album)
    if open_:
        _touch(share)
    return _json(_shared_view(album, token, open_), grant=True)


@router.post("/api/shared/{token}/unlock")
def unlock(token: str, request: Request, body: Any = Body(None)):
    _check_origin(request)
    body = _object(body)
    share, album = _resolve_or_404(token)
    if not _needs_password(album):
        return _json(_shared_view(album, token, True), grant=True)
    address = client_address(request)
    wait = limiter.retry_after(str(share["id"]), address)
    if wait > 0:
        seconds = max(1, int(wait + 0.999))
        raise _error(429, "rate_limited", "Too many tries. Wait and try again.", headers={"Retry-After": str(seconds)},
                     retryAfterMs=int(wait * 1000))
    password = body.get("password")
    if not isinstance(password, str) or len(password) > PASSWORD_MAX or not verify_password(password, _password_hash(album)):
        limiter.fail(str(share["id"]), address)
        raise _error(401, "bad_password", "Wrong password")
    limiter.clear(str(share["id"]), address)
    _touch(share)
    out = _json(_shared_view(album, token, True), grant=True)
    _set_unlock_cookie(request, out, share, album)
    return out
