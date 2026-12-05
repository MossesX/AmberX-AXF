"""X Gallery console plugin, server routes. Mounted at /api/plugins/xgallery/.

The console never talks to the gallery from the browser: these routes relay to the app's own API (xgallery@1,
apps/xgallery/spec/XGALLERY.md) with the owner service token, so the token stays on the server.

  GET  status                      is the app up, what it reports about itself, counts (media, albums, posts, comments)
  GET  config                      what this plugin is pointed at (no secrets)
  GET  media[/…]    POST media[/…]     → the app's /api/media[/…]
  GET  albums[/…]   POST albums[/…]    → the app's /api/albums[/…]
  GET  posts[/…]    POST posts[/…]     → the app's /api/posts[/…]
  GET  comments[/…] POST comments[/…]  → the app's /api/comments[/…]
  POST restart                     restart the app through Coolify (needs { confirm: true })

A passthrough keeps the query string, the body (JSON or multipart, byte for byte) and the app's status and body.
The app edits and deletes with PATCH, PUT and DELETE; a POST with `?_method=PATCH|PUT|DELETE` is sent on as that
method (a DELETE also needs `&confirm=true`), so every owner action is reachable through GET and POST alone.

Environment (never sent to the browser):
  XGALLERY_URL             the app's address (default https://xgallery.amberxai.com; plain http only to this machine
                           or to the container name `xgallery` on the VPS's Docker network)
  XGALLERY_SERVICE_TOKEN   the owner service token, sent as `Authorization: Bearer …`
  XGALLERY_UPLOAD_MAX_MB   the largest body a passthrough relays (default 256, the app's video limit)
  XGALLERY_COOLIFY_UUID    the app's Coolify application id, for restart (with COOLIFY_URL + COOLIFY_TOKEN)

Systems check (axf.health@1): `xgallery.up` goes red when the app does not answer; its auto-fix restarts the app
through Coolify.
"""
from __future__ import annotations

import os
import threading
import time
from typing import Any, Callable
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

import axf_framework  # noqa: F401 — framework/python on sys.path
from axf_server import http as axf_http

import plugin_services

router = APIRouter()
FOLDER = "xgallery"
HEALTH = "axf.health@1"
CHECK_ID = "xgallery.up"
DEFAULT_URL = "https://xgallery.amberxai.com"
INTERNAL_HOSTS = ("xgallery",)       # the app's container on the VPS's own Docker network
COOLIFY_INTERNAL_HOSTS = ("coolify",)
UPLOAD_MAX_MB_DEFAULT = 256          # the contract's video limit (the axf-data blob limit)
UPLOAD_MAX_MB_CEILING = 256
READ_MAX_BYTES = 8 * 1024 * 1024     # JSON answers and thumbnails; originals are opened in the app itself
TIMEOUT_S = 30.0
UPLOAD_TIMEOUT_S = 300.0
HEALTH_TIMEOUT_S = 8.0
COUNT_PAGE = 100                     # the contract's largest list page
COUNT_PAGES_MAX = 20                 # counts stop at 2000 and say "more" when a list has no total
STATUS_TTL_S = 15.0
RESTART_WAIT_S = 120
OVERRIDES = ("PATCH", "PUT", "DELETE")
# What a passthrough hands back from the app's answer. Cookies never cross: the service token is the only identity.
KEEP_HEADERS = ("content-type", "etag", "cache-control", "content-range", "accept-ranges", "retry-after")
# The four areas the console drives, and the counts the overview shows: (area, list path, extra query).
AREAS = ("media", "albums", "posts", "comments")
COUNTS = (("media", "media", ""), ("albums", "albums", ""), ("posts", "posts", ""), ("comments", "comments/recent", ""))

# Tests swap the transport (axf_server.http Transport) instead of opening sockets.
transport: Callable[..., Any] | None = None


# ── configuration ───────────────────────────────────────────────────────────────────────────────────────────────────

def app_url() -> str:
    return (os.environ.get("XGALLERY_URL") or DEFAULT_URL).strip().rstrip("/")


def service_token() -> str:
    return (os.environ.get("XGALLERY_SERVICE_TOKEN") or "").strip()


def upload_max_bytes() -> int:
    try:
        mb = int(os.environ.get("XGALLERY_UPLOAD_MAX_MB") or UPLOAD_MAX_MB_DEFAULT)
    except ValueError:
        mb = UPLOAD_MAX_MB_DEFAULT
    return max(1, min(UPLOAD_MAX_MB_CEILING, mb)) * 1024 * 1024


def url_ok() -> bool:
    return axf_http.target_ok(app_url(), INTERNAL_HOSTS)


def coolify() -> dict[str, str]:
    return {"url": (os.environ.get("COOLIFY_URL") or "").strip().rstrip("/"), "token": (os.environ.get("COOLIFY_TOKEN") or "").strip(),
            "uuid": (os.environ.get("XGALLERY_COOLIFY_UUID") or "").strip()}


def restart_ready() -> bool:
    c = coolify()
    return bool(c["url"] and c["token"] and c["uuid"]) and axf_http.target_ok(c["url"], COOLIFY_INTERNAL_HOSTS)


def config() -> dict[str, Any]:
    return {"url": app_url(), "urlOk": url_ok(), "tokenSet": bool(service_token()), "uploadMaxBytes": upload_max_bytes(),
            "restartReady": restart_ready()}


# ── the relay ───────────────────────────────────────────────────────────────────────────────────────────────────────

def call(method: str, path: str, *, query: str = "", body: bytes | None = None, headers: dict[str, str] | None = None,
         timeout: float = TIMEOUT_S, max_bytes: int = READ_MAX_BYTES, auth: bool = True) -> axf_http.Response:
    """One request to the app's API. `path` is under /api/. Raises HTTPException(502/503) when the app can't be asked."""
    if not url_ok():
        raise HTTPException(503, "XGALLERY_URL is not an address the console may call (https, or http to this machine or the xgallery container).")
    hdrs = {"Accept": "application/json", **(headers or {})}
    if auth and service_token():
        hdrs["Authorization"] = f"Bearer {service_token()}"
    url = f"{app_url()}/api/{path.lstrip('/')}" + (f"?{query}" if query else "")
    try:
        return axf_http.request(method, url, headers=hdrs, body=body, timeout=timeout, max_bytes=max_bytes,
                                allow_http_hosts=INTERNAL_HOSTS, transport=transport)
    except axf_http.ResponseTooLarge:
        raise HTTPException(502, "The gallery's answer is too large to relay; open it in the app.") from None
    except axf_http.TargetRefused:
        raise HTTPException(503, "XGALLERY_URL is not an address the console may call.") from None
    except Exception:  # noqa: BLE001 — network errors differ per transport; none of them may leak the token
        raise HTTPException(502, "X Gallery did not answer.") from None


def clean_path(area: str, rest: str) -> str:
    """The app path for a passthrough: the area plus the caller's sub-path, each segment encoded, no dot segments."""
    parts = [p for p in rest.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise HTTPException(400, "Bad path")
    return "/".join([area, *(quote(p, safe="") for p in parts)])


def split_query(raw: str) -> tuple[str, str, bool]:
    """The query string without the relay's own parameters: (query for the app, _method override, confirm)."""
    keep, override, confirm = [], "", False
    for pair in raw.split("&") if raw else []:
        name, _, value = pair.partition("=")
        if name == "_method":
            override = value.upper()
        elif name == "confirm":
            confirm = value.lower() in ("1", "true", "yes")
        else:
            keep.append(pair)
    return "&".join(keep), override, confirm


def relay(resp: axf_http.Response) -> Response:
    headers = {k: v for k, v in resp.headers.items() if k.lower() in KEEP_HEADERS and k.lower() != "content-type"}
    ctype = next((v for k, v in resp.headers.items() if k.lower() == "content-type"), None)
    return Response(content=resp.body, status_code=resp.status, headers=headers, media_type=ctype)


def read(area: str, rest: str, request: Request) -> Response:
    query, _, _ = split_query(request.url.query)
    fwd = {k: request.headers[k] for k in ("range", "if-none-match") if k in request.headers}
    if "accept" in request.headers:
        fwd["Accept"] = request.headers["accept"]
    return relay(call("GET", clean_path(area, rest), query=query, headers=fwd))


async def write(area: str, rest: str, request: Request) -> Response:
    query, override, confirm = split_query(request.url.query)
    if override and override not in OVERRIDES:
        raise HTTPException(400, "_method is PATCH, PUT or DELETE")
    if override == "DELETE" and not confirm:
        raise HTTPException(400, "A delete needs confirm=true")
    limit = upload_max_bytes()
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise HTTPException(413, f"Larger than the upload limit ({limit // (1024 * 1024)} MB).")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise HTTPException(413, f"Larger than the upload limit ({limit // (1024 * 1024)} MB).")
    fwd = {"Content-Type": request.headers["content-type"]} if "content-type" in request.headers else {}
    big = len(body) > READ_MAX_BYTES
    from starlette.concurrency import run_in_threadpool
    resp = await run_in_threadpool(lambda: call(override or "POST", clean_path(area, rest), query=query, body=bytes(body) if body else None,
                                                headers=fwd, timeout=UPLOAD_TIMEOUT_S if big else TIMEOUT_S))
    forget_status()
    return relay(resp)


# ── status ──────────────────────────────────────────────────────────────────────────────────────────────────────────

_status_lock = threading.Lock()
_status_cache: tuple[float, dict[str, Any]] | None = None


def forget_status() -> None:
    global _status_cache
    with _status_lock:
        _status_cache = None


def app_health() -> dict[str, Any]:
    """The app's own /api/health, as { up, status, detail, … }. Never raises."""
    if not url_ok():
        return {"up": False, "status": 0, "detail": "XGALLERY_URL is not an address the console may call."}
    try:
        resp = call("GET", "health", timeout=HEALTH_TIMEOUT_S, auth=False)
    except HTTPException as e:
        return {"up": False, "status": 0, "detail": str(e.detail)}
    try:
        body = resp.json() if resp.ok else None
    except ValueError:
        body = None
    if not resp.ok or not isinstance(body, dict) or body.get("ok") is not True:
        return {"up": False, "status": resp.status, "detail": f"The app answered {resp.status} to its health check."}
    return {"up": True, "status": resp.status, "detail": "", "data": body.get("data") is True, "secret": body.get("secret") is True,
            "web": body.get("web") is True, "routes": body.get("routes") if isinstance(body.get("routes"), list) else []}


def count(path: str) -> dict[str, Any]:
    """How many things a list holds: its `total` when the app gives one, else its pages counted (up to a cap).
    { n, more, ok }: `more` = there are more than n; `ok` False when the list could not be read (n is None)."""
    n, after = 0, ""
    for _ in range(COUNT_PAGES_MAX):
        try:
            resp = call("GET", path, query=f"limit={COUNT_PAGE}" + (f"&after={quote(after, safe='')}" if after else ""))
            body = resp.json() if resp.ok else None
        except (HTTPException, ValueError):
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("items"), list):
            return {"n": None, "more": False, "ok": False}
        if isinstance(body.get("total"), int) and not isinstance(body.get("total"), bool):
            return {"n": body["total"], "more": False, "ok": True}
        n += len(body["items"])
        after = body.get("next") if isinstance(body.get("next"), str) else ""
        if not after:
            return {"n": n, "more": False, "ok": True}
    return {"n": n, "more": True, "ok": True}


def is_owner() -> bool | None:
    """Whether the app takes the service token as the owner (None when it could not be asked)."""
    if not service_token():
        return False
    try:
        resp = call("GET", "auth/me")
        body = resp.json() if resp.ok else None
    except (HTTPException, ValueError):
        return None
    if not isinstance(body, dict):
        return None
    return body.get("owner") is True or body.get("role") == "owner"


def build_status() -> dict[str, Any]:
    health = app_health()
    out: dict[str, Any] = {"$axf": "xgallery-console-status@1", "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                           **config(), "up": health["up"], "health": health, "owner": None, "counts": {}}
    if health["up"]:
        out["owner"] = is_owner()
        out["counts"] = {name: count(path) for name, path, _ in COUNTS}
    return out


def status(fresh: bool = False) -> dict[str, Any]:
    global _status_cache
    with _status_lock:
        hit = _status_cache
    if not fresh and hit and time.monotonic() - hit[0] < STATUS_TTL_S:
        return hit[1]
    out = build_status()
    with _status_lock:
        _status_cache = (time.monotonic(), out)
    return out


# ── restart (Coolify) and the systems check item ────────────────────────────────────────────────────────────────────

def restart() -> dict[str, Any]:
    """Ask Coolify to restart the app. An auto-fix answer: { state: started | failed, message, waitS? }."""
    c = coolify()
    if not c["uuid"]:
        return {"state": "failed", "message": "XGALLERY_COOLIFY_UUID is not set on the console, so it does not know which Coolify app to restart."}
    if not c["url"] or not c["token"]:
        return {"state": "failed", "message": "Coolify is not connected (COOLIFY_URL and COOLIFY_TOKEN on the console)."}
    if not axf_http.target_ok(c["url"], COOLIFY_INTERNAL_HOSTS):
        return {"state": "failed", "message": "COOLIFY_URL is not https, so the token is not sent."}
    try:
        resp = axf_http.request("POST", f"{c['url']}/api/v1/applications/{quote(c['uuid'], safe='')}/restart",
                                headers={"Authorization": f"Bearer {c['token']}", "Accept": "application/json"}, timeout=TIMEOUT_S,
                                allow_http_hosts=COOLIFY_INTERNAL_HOSTS, transport=transport)
    except Exception:  # noqa: BLE001 — never leak the token through an error
        return {"state": "failed", "message": "Coolify did not answer the restart request."}
    forget_status()
    if not resp.ok:
        return {"state": "failed", "message": f"Coolify refused the restart ({resp.status})."}
    return {"state": "started", "message": "Restarting X Gallery through Coolify.", "waitS": RESTART_WAIT_S}


def health_probe() -> dict[str, Any]:
    """The systems check item, in plain words."""
    s = status(fresh=True)
    h = s["health"]
    link = app_url()
    if not s["urlOk"]:
        return {"status": "error", "summary": "The console's address for X Gallery (XGALLERY_URL) is not one it may call.", "details": [h["detail"]], "link": link}
    if not h["up"]:
        answered = h["status"] > 0
        return {"status": "error", "summary": "X Gallery is down: nobody can open the gallery." if not answered else f"X Gallery is not working (it answered {h['status']}).",
                "details": [h["detail"]], "unreachable": not answered, "link": link}
    missing = [label for key, label in (("data", "its data store"), ("secret", "its signing secret"), ("web", "its built web app")) if not h.get(key)]
    if missing:
        return {"status": "error", "summary": f"X Gallery is running but is missing {', '.join(missing)}.",
                "details": ["Set the missing piece in the app's environment in Coolify, then redeploy it."], "link": link}
    if not s["tokenSet"]:
        return {"status": "warn", "summary": "X Gallery is up, but the console has no owner service token, so it can only see what visitors see.",
                "details": ["Set XGALLERY_SERVICE_TOKEN in the console's environment and restart the console."], "link": link}
    if s["owner"] is False:
        return {"status": "warn", "summary": "X Gallery is up, but it does not accept the console's owner service token.",
                "details": ["The token on the console and the one the app expects differ, or the app does not take a service token yet."], "link": link}
    return {"status": "ok", "summary": "X Gallery is up.", "details": [], "link": link}


_health_done = False


def ensure_health() -> bool:
    """Registers the check once the systems check provides axf.health@1 (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    reg = plugin_services.get(HEALTH)
    if reg is None:
        return False
    try:
        reg.register({"id": CHECK_ID, "label": "X Gallery", "service": "coolify", "order": 66, "interval": 5 * 60, "run": health_probe,
                      "breaks": "xgallery.amberxai.com does not open: nobody can see the feed, the albums or a private link, and Brett cannot post.",
                      "links": [{"label": "Open X Gallery", "url": DEFAULT_URL}],
                      "instructions": ["Auto fix restarts the app through Coolify (it needs XGALLERY_COOLIFY_UUID, COOLIFY_URL and COOLIFY_TOKEN on the console).",
                                       "If it stays down: Coolify → X Gallery → Logs, fix what it says, then Redeploy.",
                                       f"GET /api/plugins/{FOLDER}/status shows what the console sees."],
                      "autoFix": {"label": "Restart X Gallery", "run": restart}}, FOLDER)
    except Exception:  # noqa: BLE001 — the plugin works without its check
        return False
    _health_done = True
    return True


def register_later(tries: int = 12) -> None:
    if not ensure_health() and tries > 1:
        t = threading.Timer(5.0, register_later, args=(tries - 1,))
        t.daemon = True
        t.start()


# ── routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/status")
def get_status(fresh: bool = False) -> dict[str, Any]:
    """Whether X Gallery is up, what it reports about itself (data store, signing secret, web app), whether it takes the console's owner token, and how many media items, albums, posts and comments it holds. `fresh=true` skips the 15-second cache."""
    return status(fresh)


@router.get("/config")
def get_config() -> dict[str, Any]:
    """What this plugin is pointed at: the app's address, whether the owner service token is set, the upload limit in bytes and whether a restart through Coolify is set up. No secrets."""
    return config()


@router.post("/restart")
async def post_restart(request: Request) -> dict[str, Any]:
    """Restart X Gallery through Coolify. Needs { confirm: true }. The gallery is offline for a few seconds while it restarts."""
    try:
        data = await request.json()
    except ValueError:
        data = None
    if not isinstance(data, dict) or data.get("confirm") is not True:
        raise HTTPException(400, "A restart needs confirm: true")
    from starlette.concurrency import run_in_threadpool
    out = await run_in_threadpool(restart)
    if out["state"] == "failed":
        raise HTTPException(503, out["message"])
    return out


@router.get("/media")
@router.get("/media/{rest:path}")
def get_media(request: Request, rest: str = "") -> Response:
    """Read the gallery's media as the owner: the list (kind=photo|video|all, filter=unfiled, limit, after), one item by id, or its likes and comments. The app's answer is passed through."""
    return read("media", rest, request)


@router.post("/media")
@router.post("/media/{rest:path}")
async def post_media(request: Request, rest: str = "") -> Response:
    """Write to the gallery's media as the owner: upload one file (multipart: file, caption, takenAt, albumId) or comment on an item. With _method=PATCH it edits an item, with _method=DELETE&confirm=true it deletes one."""
    return await write("media", rest, request)


@router.get("/albums")
@router.get("/albums/{rest:path}")
def get_albums(request: Request, rest: str = "") -> Response:
    """Read the gallery's albums as the owner: the list (visibility=public|private|all), one album by id, its items, or its share links. The app's answer is passed through."""
    return read("albums", rest, request)


@router.post("/albums")
@router.post("/albums/{rest:path}")
async def post_albums(request: Request, rest: str = "") -> Response:
    """Write to the gallery's albums as the owner: create an album, add items to one, or make a share link. With _method=PATCH or PUT it edits an album or its order, with _method=DELETE&confirm=true it deletes an album, an item from it or a share link."""
    return await write("albums", rest, request)


@router.get("/posts")
@router.get("/posts/{rest:path}")
def get_posts(request: Request, rest: str = "") -> Response:
    """Read the gallery's posts as the owner: every post including hidden ones, one post by id, or its likes and comments. The app's answer is passed through."""
    return read("posts", rest, request)


@router.post("/posts")
@router.post("/posts/{rest:path}")
async def post_posts(request: Request, rest: str = "") -> Response:
    """Write to the gallery's posts as the owner: publish a post (text, mediaIds) or comment on one. With _method=PATCH it edits a post, with _method=DELETE&confirm=true it deletes a post or a comment on it."""
    return await write("posts", rest, request)


@router.get("/comments")
@router.get("/comments/{rest:path}")
def get_comments(request: Request, rest: str = "") -> Response:
    """Read the gallery's comments as the owner: comments/recent is every comment on every photo, video and post, newest first, hidden ones flagged."""
    return read("comments", rest or "recent", request)


@router.post("/comments")
@router.post("/comments/{rest:path}")
async def post_comments(request: Request, rest: str = "") -> Response:
    """Write to the gallery's comment routes as the owner. The app's answer is passed through."""
    return await write("comments", rest, request)
