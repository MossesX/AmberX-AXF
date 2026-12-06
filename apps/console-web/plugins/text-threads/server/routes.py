"""Text Threads, server routes. Mounted at /api/plugins/text-threads/ (console token, 404 while the plugin is off).

Thin routes over the Text Threads service API (apps/text-threads, https://johnny.amberxai.com): each one calls the
service with the service token and returns the service's JSON unchanged.

  GET    threads                         every conversation: name, numbers, message count, dates, size, share link
  GET    threads/{thread_id}/messages    one page of a conversation (?before= | ?after= message id, ?around= UTC ms, ?limit=)
  PATCH  threads/{thread_id}             {name} rename (an empty name puts the original back)
  DELETE threads/{thread_id}?confirm=true  delete a conversation, its messages and its media, for good
  POST   threads/{thread_id}/shares      {expiresAt?, passcode?} make the public link (the old one stops working)
  GET    shares                          every share link: thread, state (live, expired, revoked), expiry, passcode
  DELETE shares/{share_id}               revoke a link at once
  GET    imports                         every uploaded backup and its counts
  GET    imports/{import_id}             one import's report: per conversation, totals, what is missing
  GET    settings | PUT settings         {serviceUrl, tokenEnv}; the token itself is never stored or returned

Settings are one file in the plugin's data folder (settings.json). The service token is read from the console's
environment on every call, from the variable the settings name (default AXF_TEXT_THREADS_TOKEN; it holds the
service's TT_ADMIN_TOKEN). Only names starting with AXF_TEXT_THREADS_ or TT_ are accepted, so the settings can never
point another secret of the console at the service URL.

Service answers: 2xx is returned as it is; 400, 404, 409, 410, 413 and 422 keep their status and `detail`; 401 / 403
and a redirect to the sign-in page become 502 (the console's own 401 means "console token", which this is not);
anything else, a timeout or a refused connection is 502; no token in the environment is 503 with what to set.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import JSONResponse

router = APIRouter()
FOLDER = Path(__file__).resolve().parents[1].name

DEFAULT_URL = "https://johnny.amberxai.com"
DEFAULT_TOKEN_ENV = "AXF_TEXT_THREADS_TOKEN"
URL_ENV = "AXF_TEXT_THREADS_URL"
TOKEN_ENV_NAME = re.compile(r"^(AXF_TEXT_THREADS_|TT_)[A-Z0-9_]{1,48}$")
ID = re.compile(r"^[0-9]{1,18}$")
PASS_THROUGH = (400, 404, 409, 410, 413, 422)
TIMEOUT_S = 20.0
MAX_BYTES = 32 * 1024 * 1024
MAX_URL = 300


# ── settings ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def data_dir() -> Path:
    """The plugin's data folder (lifecycle.dataDir)."""
    base = os.environ.get("AXF_PLUGINS_DATA_DIR")
    if base:
        return Path(base) / FOLDER
    try:
        import console_context as cx

        root = Path(cx.ROOT)
    except Exception:  # noqa: BLE001 - outside the console (tests, tools): the checkout this file is in
        root = Path(__file__).resolve().parents[5]
    return root / ".axf-console" / "plugins" / FOLDER


def settings_file() -> Path:
    return data_dir() / "settings.json"


def clean_url(value: Any) -> str:
    """A service base URL without a trailing slash; ValueError says what is wrong with it."""
    url = str(value or "").strip().rstrip("/")
    if not url or len(url) > MAX_URL:
        raise ValueError("the service URL is empty or too long")
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("the service URL must start with https:// (or http:// for an address inside the VPS)")
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("the service URL is only the address: no sign-in, no ? and no #")
    return url


def clean_token_env(value: Any) -> str:
    name = str(value or "").strip()
    if not TOKEN_ENV_NAME.match(name):
        raise ValueError("the token variable name must start with AXF_TEXT_THREADS_ or TT_ (capitals, digits, _)")
    return name


def read_settings() -> dict[str, str]:
    """{serviceUrl, tokenEnv}: the saved file, else AXF_TEXT_THREADS_URL, else the defaults. Bad saved values are ignored."""
    saved: dict[str, Any] = {}
    try:
        j = json.loads(settings_file().read_text("utf-8"))
        if isinstance(j, dict):
            saved = j
    except (OSError, ValueError):
        pass
    out = {"serviceUrl": DEFAULT_URL, "tokenEnv": DEFAULT_TOKEN_ENV}
    for candidate in (os.environ.get(URL_ENV), saved.get("serviceUrl")):
        if candidate:
            try:
                out["serviceUrl"] = clean_url(candidate)
            except ValueError:
                pass
    if saved.get("tokenEnv"):
        try:
            out["tokenEnv"] = clean_token_env(saved["tokenEnv"])
        except ValueError:
            pass
    return out


def write_settings(values: dict[str, str]) -> None:
    d = data_dir()
    d.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = d / "settings.json.tmp"
    tmp.write_text(json.dumps(values, indent=2) + "\n", "utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, settings_file())


def service_token(settings: Optional[dict[str, str]] = None) -> str:
    return (os.environ.get((settings or read_settings())["tokenEnv"]) or "").strip()


def settings_out() -> dict[str, Any]:
    s = read_settings()
    return {**s, "tokenSet": bool(service_token(s)), "defaults": {"serviceUrl": DEFAULT_URL, "tokenEnv": DEFAULT_TOKEN_ENV}}


# ── the service call ──────────────────────────────────────────────────────────────────────────────────────────────────

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """The sign-in wall answers an unknown caller with a redirect: report it, never follow it with the token."""

    def redirect_request(self, *a: Any, **k: Any) -> None:  # noqa: D102
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _detail(raw: bytes, fallback: str) -> str:
    try:
        j = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return fallback
    d = j.get("detail") if isinstance(j, dict) else None
    if isinstance(d, str) and d.strip():
        return d.strip()[:400]
    return fallback if d is None else json.dumps(d)[:400]


def call_service(method: str, path: str, query: Optional[dict[str, Any]] = None, body: Any = None) -> tuple[int, Any]:
    """Call the service API: (status, parsed JSON) for a 2xx answer, HTTPException for everything else."""
    s = read_settings()
    token = service_token(s)
    if not token:
        raise HTTPException(status_code=503, detail=f"No service token: set {s['tokenEnv']} in the console's environment to the Text Threads service's TT_ADMIN_TOKEN.")
    url = s["serviceUrl"] + path
    q = {k: v for k, v in (query or {}).items() if v is not None}
    if q:
        url += "?" + urllib.parse.urlencode(q)
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json", "User-Agent": "axf-console-text-threads"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with _OPENER.open(req, timeout=TIMEOUT_S) as r:
            status, raw = r.status, r.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raw = e.read(65536) if e.fp else b""
        if e.code in PASS_THROUGH:
            raise HTTPException(status_code=e.code, detail=_detail(raw, f"the Text Threads service answered {e.code}")) from None
        if e.code in (401, 403) or 300 <= e.code < 400:
            raise HTTPException(status_code=502, detail=f"The Text Threads service did not accept the service token ({e.code}). Check that {s['tokenEnv']} matches its TT_ADMIN_TOKEN and that the service URL reaches the API without the sign-in wall.") from None
        raise HTTPException(status_code=502, detail=f"The Text Threads service answered {e.code}: {_detail(raw, 'no detail')}") from None
    except (urllib.error.URLError, OSError, ValueError) as e:
        why = getattr(e, "reason", None) or e
        raise HTTPException(status_code=502, detail=f"The Text Threads service at {s['serviceUrl']} can't be reached: {str(why)[:200]}") from None
    if len(raw) > MAX_BYTES:
        raise HTTPException(status_code=502, detail="The Text Threads service's answer is too large; ask for fewer messages.")
    if not raw.strip():
        return status, None
    try:
        return status, json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=502, detail="The Text Threads service did not answer with JSON; check the service URL.") from None


def _relay(method: str, path: str, query: Optional[dict[str, Any]] = None, body: Any = None) -> JSONResponse:
    status, out = call_service(method, path, query, body)
    return JSONResponse(out, status_code=status if status != 204 else 200)


def _id(value: str, what: str) -> str:
    """Service ids are whole numbers; anything else is not found (and never reaches the service's URL)."""
    v = str(value).strip()
    if not ID.match(v):
        raise HTTPException(status_code=404, detail=f"{what} not found")
    return v


# ── routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/threads")
def list_threads() -> JSONResponse:
    """Every text-message conversation: its name, the phone numbers in it, how many messages, first and last date, media size and whether it has a share link."""
    return _relay("GET", "/api/threads")


@router.get("/threads/{thread_id}/messages")
def list_messages(thread_id: str, before: Optional[int] = None, after: Optional[int] = None, around: Optional[int] = None, limit: Optional[int] = None) -> JSONResponse:
    """One page of a conversation's messages, oldest first, with who sent each one, when, the text and its attachments."""
    return _relay("GET", f"/api/threads/{_id(thread_id, 'thread')}/messages", {"before": before, "after": after, "around": around, "limit": limit})


@router.patch("/threads/{thread_id}")
def rename_thread(thread_id: str, body: dict = Body(...)) -> JSONResponse:
    """Rename a conversation. An empty name puts the original name back."""
    name = body.get("name") if isinstance(body, dict) else None
    if name is not None and not isinstance(name, str):
        raise HTTPException(status_code=422, detail="name must be text")
    return _relay("PATCH", f"/api/threads/{_id(thread_id, 'thread')}", body={"name": name or ""})


@router.delete("/threads/{thread_id}")
def delete_thread(thread_id: str, confirm: bool = False) -> JSONResponse:
    """Delete a conversation for good: its messages, its photos and videos and its share link."""
    tid = _id(thread_id, "thread")
    if not confirm:
        raise HTTPException(status_code=400, detail="Deleting a conversation removes its messages and media for good: send confirm=true to do it.")
    return _relay("DELETE", f"/api/threads/{tid}")


@router.post("/threads/{thread_id}/shares")
def create_share(thread_id: str, body: Optional[dict] = Body(default=None)) -> JSONResponse:
    """Make the public link to one conversation, optionally with an expiry date and a passcode. The link is shown once; an older link to the same conversation stops working."""
    body = body if isinstance(body, dict) else {}
    payload = {k: body[k] for k in ("expiresAt", "passcode") if body.get(k) not in (None, "")}
    return _relay("POST", f"/api/threads/{_id(thread_id, 'thread')}/shares", body=payload)


@router.get("/shares")
def list_shares() -> JSONResponse:
    """Every share link: which conversation it opens, whether it is live, expired or revoked, when it expires and whether it has a passcode."""
    return _relay("GET", "/api/shares")


@router.delete("/shares/{share_id}")
def revoke_share(share_id: str) -> JSONResponse:
    """Revoke a share link. It stops working at once."""
    return _relay("DELETE", f"/api/shares/{_id(share_id, 'share')}")


@router.get("/imports")
def list_imports() -> JSONResponse:
    """Every uploaded backup: file name, size, status and how many SMS, MMS/RCS messages and attachments it brought in."""
    return _relay("GET", "/api/imports")


@router.get("/imports/{import_id}")
def get_import(import_id: str) -> JSONResponse:
    """One import's report: counts per conversation and in total, next to the count the backup file claims, so missing messages show."""
    return _relay("GET", f"/api/imports/{_id(import_id, 'import')}")


@router.get("/settings")
def get_settings() -> dict[str, Any]:
    """Where the Text Threads service is, which environment variable holds its token and whether that variable is set. The token is never shown."""
    return settings_out()


@router.put("/settings")
def put_settings(body: dict = Body(...)) -> dict[str, Any]:
    """Change the service address or the name of the environment variable that holds the service token."""
    if not isinstance(body, dict):
        raise HTTPException(status_code=422, detail="send {serviceUrl?, tokenEnv?}")
    current = read_settings()
    try:
        values = {
            "serviceUrl": clean_url(body["serviceUrl"]) if body.get("serviceUrl") else (DEFAULT_URL if "serviceUrl" in body else current["serviceUrl"]),
            "tokenEnv": clean_token_env(body["tokenEnv"]) if body.get("tokenEnv") else (DEFAULT_TOKEN_ENV if "tokenEnv" in body else current["tokenEnv"]),
        }
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    write_settings(values)
    return settings_out()
