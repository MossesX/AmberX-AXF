"""Share links for James's gallery: a link to one album or one photo or video, open (anyone with the link) or behind a
password he sets, with an optional expiry date; he sees every link he made and turns any off.

Console side (console token), mounted with the plugin at /api/plugins/hub-gallery/gallery/links:
  GET    gallery/links              every link and where it stands (on | off | expired | broken)   kind?, target?
  POST   gallery/links              make one        { kind: album | file, target, password?, expires?, label? }
  PATCH  gallery/links/{lid}        turn it on or off, rename it        { active?, label? }
  DELETE gallery/links/{lid}        delete it for good

Public side (the plugin's device routes: no console token, the link is the key), /api/plugins/hub-gallery/device/s/ (and the address from before the split, /api/plugins/<old>/device/s/):
  GET    s/{token}                  the shared album or file as a page (the password form first when it has one)
  POST   s/{token}                  the password (form field password): right = a cookie for this link only
  GET    s/{token}/m?name=          one photo or video of what was shared (dl=1 downloads it; Range works)

What a link shows is worked out every time it is opened, never stored: an album link shows the photos and videos in
that album now, a file link that one file, and nothing else: any other name is a 404 whatever the link. A link stops
working when it is turned off, its expiry passes, what it shares is gone, or the album (or the file's album) turned
private; every one of those answers the same 404 page, so a stranger learns nothing from it. Private albums can't be
shared at all. Passwords are kept as salted hashes; wrong ones are throttled per link and per address.

The links are one small document through the data layer (data-store@1); the link token is kept so James can copy it again.
"""
from __future__ import annotations

import html
import hmac
import os
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

import data_store

from .hub_files import F
from . import gallery as G

router = APIRouter()
device_router = APIRouter()

FOLDER = G.FOLDER
DOC = "share-links.json"
SCHEMA = "mcp-share-links@1"
KINDS = ("album", "file")
MAX_LINKS = 1000
MAX_LABEL = 80
MIN_PASSWORD, MAX_PASSWORD = 4, 200
ACCESS_SECONDS = 12 * 3600
SHARE_PATH = "/api/plugins/hub-gallery/device/s/"  # links made before the split (…/mcp-client/device/s/…) still answer: plugin.json deviceRouteAliases
GONE = "This link doesn't work any more. Ask the person who sent it for a new one."

_lock = threading.RLock()


class ShareError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


def _now() -> float:
    return time.time()


def _load() -> dict[str, Any]:
    d = data_store.plugin(FOLDER).read_json_moved(DOC, {}, G.MOVED_FROM)
    d = d if isinstance(d, dict) else {}
    d["links"] = {k: v for k, v in (d.get("links") or {}).items() if isinstance(v, dict) and v.get("token")}
    return d


def _save(d: dict[str, Any]) -> None:
    data_store.plugin(FOLDER).write_json(DOC, {"$axf": SCHEMA, "links": d["links"]})


def _expiry(raw: Any) -> str | None:
    """"" / None = never; YYYY-MM-DD = the end of that day (UTC); or a full ISO time. Always ahead of now."""
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        if len(s) == 10:
            dt = datetime.strptime(s, "%Y-%m-%d").replace(hour=23, minute=59, second=59, tzinfo=timezone.utc)
        else:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            dt = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        raise ShareError(400, "The expiry is a date (YYYY-MM-DD) or an ISO time.") from None
    if dt.timestamp() <= _now():
        raise ShareError(400, "The expiry date has already passed.")
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _expired(link: dict[str, Any]) -> bool:
    e = link.get("expires")
    if not e:
        return False
    try:
        return datetime.fromisoformat(e.replace("Z", "+00:00")).timestamp() <= _now()
    except ValueError:
        return True


def _target(link: dict[str, Any]) -> tuple[str, list[str]] | None:
    """(what it is called, the names it may show now), or None when what it shares is gone or private now."""
    if link["kind"] == "album":
        d = G._load()
        a = next((x for x in d["albums"] if x["id"] == link["target"]), None)
        if not a or a.get("private"):
            return None
        return a["name"], G.album_names(a["id"])
    try:
        _, row = F.store().get(link["target"])
    except F.FilesError:
        return None
    if not G.media_kind(row["name"]) or G.is_private(row["name"]):
        return None
    return row["name"], [row["name"]]


def status(link: dict[str, Any]) -> str:
    if not link.get("active"):
        return "off"
    if _expired(link):
        return "expired"
    return "on" if _target(link) else "broken"


def _view(link: dict[str, Any], origin: str) -> dict[str, Any]:
    t = _target(link)
    return {"id": link["id"], "kind": link["kind"], "target": link["target"], "targetName": t[0] if t else link.get("targetName", link["target"]),
            "label": link.get("label", ""), "path": SHARE_PATH + link["token"], "url": f"{origin}{SHARE_PATH}{link['token']}",
            "hasPassword": bool(link.get("password")), "expires": link.get("expires"), "active": bool(link.get("active")),
            "status": status(link), "created": link.get("created", ""), "views": int(link.get("views") or 0), "lastViewed": link.get("lastViewed")}


def origin_of(request: Request) -> str:
    env = (os.environ.get("AXF_MCP_PUBLIC_URL") or "").rstrip("/")
    if env:
        return env
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


# ── the console side ───────────────────────────────────────────────────────────────────────────────────────────────

def list_links(origin: str, kind: str = "", target: str = "") -> list[dict[str, Any]]:
    links = sorted(_load()["links"].values(), key=lambda x: x.get("created", ""), reverse=True)
    return [_view(x, origin) for x in links if (not kind or x["kind"] == kind) and (not target or x["target"] == target)]


def create(origin: str, kind: Any, target: Any, password: Any = "", expires: Any = "", label: Any = "") -> dict[str, Any]:
    if kind not in KINDS:
        raise ShareError(400, "A link shares an album or a file.")
    tgt = str(target or "")
    if kind == "album":
        d = G._load()
        a = next((x for x in d["albums"] if x["id"] == tgt), None)
        if not a:
            raise ShareError(404, "No such album.")
        if a.get("private"):
            raise ShareError(403, f"{a['name']} is private: private albums can't be shared.")
        name = a["name"]
    else:
        try:
            _, row = F.store().get(tgt)
        except F.FilesError as e:
            raise ShareError(e.status, e.message) from None
        if not G.media_kind(row["name"]):
            raise ShareError(400, "Only a photo or a video can be shared from the gallery.")
        if G.is_private(row["name"]):
            raise ShareError(403, f"{row['name']} is in a private album: move it out before sharing it.")
        tgt = name = row["name"]
    pw = str(password or "")
    if pw and not MIN_PASSWORD <= len(pw) <= MAX_PASSWORD:
        raise ShareError(400, f"A link password is {MIN_PASSWORD} to {MAX_PASSWORD} characters.")
    lab = " ".join(str(label or "").split())[:MAX_LABEL]
    exp = _expiry(expires)
    with _lock:
        d = _load()
        if len(d["links"]) >= MAX_LINKS:
            raise ShareError(400, f"At most {MAX_LINKS} links: delete some old ones first.")
        lid = secrets.token_hex(6)
        link = {"id": lid, "token": secrets.token_urlsafe(18), "kind": kind, "target": tgt, "targetName": name, "label": lab,
                "password": G.hash_secret(pw) if pw else None, "expires": exp, "active": True,
                "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "views": 0}
        d["links"][lid] = link
        _save(d)
    return _view(link, origin)


def update(origin: str, lid: str, active: Any = None, label: Any = None) -> dict[str, Any]:
    with _lock:
        d = _load()
        link = d["links"].get(lid)
        if not link:
            raise ShareError(404, "No such link.")
        if active is not None:
            link["active"] = bool(active)
        if label is not None:
            link["label"] = " ".join(str(label).split())[:MAX_LABEL]
        _save(d)
        return _view(link, origin)


def delete(lid: str) -> dict[str, Any]:
    with _lock:
        d = _load()
        if not d["links"].pop(lid, None):
            raise ShareError(404, "No such link.")
        _save(d)
    return {"deleted": lid}


# ── the public side ────────────────────────────────────────────────────────────────────────────────────────────────

def resolve(token: str) -> tuple[dict[str, Any], str, list[str]]:
    """The link, what it is called and the names it shows now, or ShareError(404) for any reason it can't."""
    link = next((x for x in _load()["links"].values() if hmac.compare_digest(str(x["token"]), str(token))), None) if token else None
    if not link or not link.get("active") or _expired(link):
        raise ShareError(404, GONE)
    t = _target(link)
    if not t:
        raise ShareError(404, GONE)
    return link, t[0], t[1]


def _pv(link: dict[str, Any]) -> str:
    return (link.get("password") or {}).get("hash", "")[:16]


def access_ok(link: dict[str, Any], cookie: str | None) -> bool:
    if not link.get("password"):
        return True
    p = G.unsign(cookie or "")
    return bool(p and p.get("s") == link["id"] and p.get("pv") == _pv(link))


def try_password(link: dict[str, Any], password: str, who: str) -> str:
    """A cookie value for this link when the password is right; ShareError otherwise (wrong ones are throttled)."""
    keys = (f"link:{link['id']}", f"link:{link['id']}:{who}")
    if G.throttled(keys[1]) or G.throttled(keys[0], tries=G.PIN_TRIES * 6):
        raise ShareError(429, "Too many wrong passwords. Wait a few minutes and try again.")
    if not G.check_secret(password, link.get("password")):
        G.throttled(keys[0], failed=True, tries=G.PIN_TRIES * 6)
        G.throttled(keys[1], failed=True)
        raise ShareError(403, "That password isn't right.")
    return G.sign({"s": link["id"], "pv": _pv(link), "exp": int(_now()) + ACCESS_SECONDS})


def counted(lid: str) -> None:
    with _lock:
        d = _load()
        link = d["links"].get(lid)
        if link:
            link["views"] = int(link.get("views") or 0) + 1
            link["lastViewed"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            _save(d)


def _cookie(link: dict[str, Any]) -> str:
    return f"axf_share_{link['id']}"


_PAGE_HEADERS = {"cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow",
                 "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}


def page(title: str, body: str) -> str:
    """A plain page (the browser's own look, light or dark; layout only): shown to people outside the console."""
    e = html.escape
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">'
            f"<title>{e(title)}</title><style>body{{margin:0 auto;max-width:72rem;padding:1rem;font-family:system-ui,sans-serif}}"
            "ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(10rem,1fr));gap:.75rem}"
            "img,video{width:100%;height:auto;display:block}figure{margin:0}figcaption{font-size:.85em;overflow-wrap:anywhere}"
            ".one img,.one video{max-height:85vh;object-fit:contain}</style></head>"
            f"<body><main>{body}</main></body></html>")


def password_page(name: str, error: str = "") -> str:
    e = html.escape
    return page(name, f"<h1>{e(name)}</h1><p>This link needs a password.</p>"
                + (f'<p role="alert"><b>{e(error)}</b></p>' if error else "")
                + '<form method="post"><p><label>Password<br><input type="password" name="password" autocomplete="current-password" required autofocus></label></p>'
                  '<p><button type="submit">Open</button></p></form>')


def shared_page(base: str, link: dict[str, Any], name: str, names: list[str]) -> str:
    e = html.escape

    def figure(n: str) -> str:
        src = f"{base}/m?name={quote(n)}"
        media = (f'<video controls playsinline preload="metadata" src="{e(src)}"></video>' if G.media_kind(n) == "video"
                 else f'<a href="{e(src)}"><img loading="lazy" src="{e(src)}" alt="{e(n)}"></a>')
        return f'<figure>{media}<figcaption>{e(n)} · <a href="{e(src)}&amp;dl=1">Download</a></figcaption></figure>'

    if link["kind"] == "file":
        return page(name, f'<h1>{e(name)}</h1><div class="one">{figure(names[0])}</div>')
    items = "".join(f"<li>{figure(n)}</li>" for n in names)
    return page(name, f"<h1>{e(name)}</h1><p>{len(names)} photo{'s' if len(names) != 1 else ''} and video{'s' if len(names) != 1 else ''}</p>"
                + (f"<ul>{items}</ul>" if items else "<p>Nothing here yet.</p>"))


def _base(request: Request, token: str) -> str:
    p = request.url.path.rstrip("/")
    return p if p.endswith(token) else p.rsplit("/", 1)[0]


def _who(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async def _call(fn, *args: Any) -> Any:
    try:
        return await run_in_threadpool(fn, *args)
    except ShareError as e:
        raise HTTPException(e.status, e.message) from None


@router.get("/gallery/links")
async def get_links(request: Request, kind: str = "", target: str = "") -> dict[str, Any]:
    return {"links": await _call(list_links, origin_of(request), kind, target), "public": bool(os.environ.get("AXF_MCP_PUBLIC_URL"))}


class LinkIn(BaseModel):
    kind: str
    target: str
    password: str = ""
    expires: str = ""
    label: str = ""


@router.post("/gallery/links")
async def post_link(body: LinkIn, request: Request) -> dict[str, Any]:
    return {"link": await _call(create, origin_of(request), body.kind, body.target, body.password, body.expires, body.label)}


class LinkPatch(BaseModel):
    active: bool | None = None
    label: str | None = None


@router.patch("/gallery/links/{lid}")
async def patch_link(lid: str, body: LinkPatch, request: Request) -> dict[str, Any]:
    return {"link": await _call(update, origin_of(request), lid, body.active, body.label)}


@router.delete("/gallery/links/{lid}")
async def delete_link(lid: str) -> dict[str, Any]:
    return await _call(delete, lid)


def _gone() -> HTMLResponse:
    return HTMLResponse(page("Link not available", f"<h1>Link not available</h1><p>{html.escape(GONE)}</p>"), status_code=404, headers=_PAGE_HEADERS)


@device_router.get("/s/{token}")
async def open_link(token: str, request: Request) -> Response:
    try:
        link, name, names = await run_in_threadpool(resolve, token)
    except ShareError:
        return _gone()
    if not access_ok(link, request.cookies.get(_cookie(link))):
        return HTMLResponse(password_page(name), headers=_PAGE_HEADERS)
    await run_in_threadpool(counted, link["id"])
    return HTMLResponse(shared_page(_base(request, token), link, name, names), headers=_PAGE_HEADERS)


@device_router.post("/s/{token}")
async def link_password(token: str, request: Request) -> Response:
    try:
        link, name, _ = await run_in_threadpool(resolve, token)
    except ShareError:
        return _gone()
    form = await request.form()
    try:
        value = await run_in_threadpool(try_password, link, str(form.get("password") or ""), _who(request))
    except ShareError as e:
        return HTMLResponse(password_page(name, e.message), status_code=e.status, headers=_PAGE_HEADERS)
    base = _base(request, token)
    out = RedirectResponse(base, status_code=303, headers=_PAGE_HEADERS)
    secure = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    out.set_cookie(_cookie(link), value, max_age=ACCESS_SECONDS, path=base, httponly=True, secure=secure, samesite="lax")
    return out


@device_router.get("/s/{token}/m")
async def link_media(token: str, request: Request, name: str = "", dl: bool = False) -> Response:
    try:
        link, _, names = await run_in_threadpool(resolve, token)
    except ShareError:
        return Response("Not found.", status_code=404, media_type="text/plain")
    if not access_ok(link, request.cookies.get(_cookie(link))) or name not in names:
        return Response("Not found.", status_code=404, media_type="text/plain")
    try:
        path, row = F.store().get(name)
    except F.FilesError:
        return Response("Not found.", status_code=404, media_type="text/plain")
    return G.media_response(path, row, dl, cache=False)  # a link turned off stops at once
