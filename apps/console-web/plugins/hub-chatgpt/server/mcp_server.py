"""A ChatGPT-compatible MCP endpoint over Files: remote MCP (Streamable HTTP, JSON answers) behind OAuth (server/oauth.py),
the way ChatGPT custom connectors and developer mode connect. Read-only: it lists, searches and reads, never changes.

    POST <base>/mcp              JSON-RPC 2.0 (one message or a batch): initialize, ping, tools/list, tools/call
    GET  <base>/mcp              405 (no server-to-client stream: every answer comes back on its POST)
    <base> = https://<console>/api/plugins/hub-chatgpt/device/chatgpt   (AXF_MCP_PUBLIC_URL sets the origin)

Tools (all readOnlyHint):
  search      { query }                         ChatGPT's shape: { results: [{ id, title, url, snippet }] }; names and
                                                the text inside the files (PDF, Word, sheets, slides, OCR'd pictures)
  fetch       { id }                            ChatGPT's shape: { id, title, text, url, metadata }; the first
                                                FETCH_BYTES of the text, metadata.nextOffset says where read_file goes on
  list_files  { query?, sort?, limit?, offset? } the files, newest first by default, and the storage line
  read_file   { name, offset?, length? }         one piece of a file's text: offset and length count bytes of its UTF-8
                                                text, cut at character edges; nextOffset until done, so any size works

Without a valid access token every call answers 401 with WWW-Authenticate: Bearer resource_metadata="…", which is how
the client finds the OAuth server. Each call is logged in the plugin's call log (server "chatgpt").
"""
from __future__ import annotations

import os
import re
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

from . import extract, oauth
from .hub_files import F

import data_store

FOLDER = "hub-chatgpt"
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
FETCH_BYTES = 100_000
READ_DEFAULT = 20_000
READ_MAX = 200_000
SEARCH_LIMIT = 20
SCAN_BYTES = 20 * 1024 * 1024  # how much of each file's text a content search reads
SNIPPET = 160

router = APIRouter()
_log_hook: Callable[[str, bool, int, str], None] | None = None


def set_log(fn: Callable[[str, bool, int, str], None]) -> None:
    global _log_hook
    _log_hook = fn


def cache_dir() -> Path:
    return data_store.plugin(FOLDER).dir / "text-cache"


def base_url(request: Request) -> str:
    """The public address of this endpoint's folder (…/device/chatgpt), as ChatGPT reaches it."""
    path = request.url.path
    prefix = path[: path.index("/chatgpt") + len("/chatgpt")] if "/chatgpt" in path else path.rstrip("/")
    origin = (os.environ.get("AXF_MCP_PUBLIC_URL") or "").rstrip("/")
    if not origin:
        proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip()
        host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
        origin = f"{proto}://{host}"
    return origin + prefix


# ── reading Files ──────────────────────────────────────────────────────────────────────────────────────────────────

def _file_url(base: str, name: str) -> str:
    """Where the person opens it: the console's Files page (a console deep link; the file itself needs its sign-in).
    The name is in the fragment so each file has its own address (ChatGPT cites files by url)."""
    console = base.split("/api/plugins/")[0]
    return f"{console}/?axf-open=view:mcp-files#file={quote(name)}"


def _text(name: str) -> tuple[Path, dict[str, Any], extract.Extracted]:
    p, row = F.store().get(name)
    return p, row, extract.text_of(p, cache_dir())


def read_piece(path: Path, offset: int, length: int) -> tuple[str, int, int]:
    """length bytes of UTF-8 text from offset, both moved to character edges. → (text, start, next)."""
    size = path.stat().st_size
    offset = max(0, min(offset, size))
    with open(path, "rb") as fh:
        fh.seek(offset)
        lead = fh.read(4)
        skip = 0
        while skip < len(lead) and (lead[skip] & 0xC0) == 0x80:  # inside a character: start at the next one
            skip += 1
        start = offset + skip
        fh.seek(start)
        raw = fh.read(length + 4)
    if len(raw) > length:
        cut = length
        while cut > 0 and (raw[cut] & 0xC0) == 0x80:
            cut -= 1
        raw = raw[:cut] if cut > 0 else raw[:length]
    return raw.decode("utf-8", "replace"), start, start + len(raw)


def _meta(row: dict[str, Any], ex: extract.Extracted, total: int) -> dict[str, Any]:
    m = {"size": row["size"], "type": row["type"], "modified": row["modified"], "kind": ex.kind, "extractedWith": ex.method, "textBytes": total}
    if ex.note:
        m["note"] = ex.note
    return m


def tool_list_files(base: str, args: dict[str, Any]) -> dict[str, Any]:
    sort = args.get("sort") or "newest"
    limit = max(1, min(int(args.get("limit") or 50), 200))
    offset = max(0, int(args.get("offset") or 0))
    rows = F.store().list(str(args.get("query") or ""), sort)
    page = rows[offset: offset + limit]
    out = {"files": [{**r, "kind": extract.kind_of(r["name"]), "url": _file_url(base, r["name"])} for r in page], "total": len(rows), "offset": offset}
    if offset + limit < len(rows):
        out["nextOffset"] = offset + limit
    st = F.store().storage()
    out["storage"] = {k: st[k] for k in ("files", "used", "quota", "level")}
    return out


def _words(q: str) -> list[str]:
    return [w for w in re.split(r"\s+", q.lower().strip()) if w]


def tool_search(base: str, args: dict[str, Any]) -> dict[str, Any]:
    words = _words(str(args.get("query") or ""))
    s = F.store()
    rows = s.list("", "newest")
    found: list[tuple[float, int, dict[str, Any]]] = []
    for i, r in enumerate(rows):
        name = r["name"].lower()
        score = sum(3 for w in words if w in name)
        snippet = ""
        try:
            _, _, ex = _text(r["name"])
        except F.FilesError:
            continue
        if ex.path is not None and words:
            text, _, _ = read_piece(ex.path, 0, SCAN_BYTES)
            low = text.lower()
            hits = [low.count(w) for w in words]
            if all(hits) or (score and any(hits)):
                score += sum(min(h, 20) for h in hits) + (5 if all(hits) else 0)
                at = low.find(words[0]) if hits[0] else low.find(next(w for w, h in zip(words, hits) if h))
                a = max(0, at - SNIPPET // 2)
                snippet = ("…" if a else "") + " ".join(text[a: a + SNIPPET].split()) + ("…" if a + SNIPPET < len(text) else "")
        if not words:
            score = 1
        if score and (not words or all(w in name for w in words) or snippet):
            found.append((score, -i, {"id": r["name"], "title": r["name"], "url": _file_url(base, r["name"]), **({"snippet": snippet} if snippet else {})}))
    if len(rows) > 0:
        extract.prune(cache_dir(), [s.dir / r["name"] for r in rows])
    found.sort(key=lambda x: (x[0], x[1]), reverse=True)
    return {"results": [f for _, _, f in found[:SEARCH_LIMIT]]}


def tool_fetch(base: str, args: dict[str, Any]) -> dict[str, Any]:
    name = str(args.get("id") or "")
    _, row, ex = _text(name)
    total = ex.path.stat().st_size if ex.path else 0
    text, _, nxt = read_piece(ex.path, 0, FETCH_BYTES) if ex.path else (ex.note, 0, 0)
    meta = _meta(row, ex, total)
    if ex.path and nxt < total:
        meta.update({"truncated": True, "nextOffset": nxt, "howToContinue": "Call read_file with this name and offset=nextOffset for the rest."})
    return {"id": row["name"], "title": row["name"], "text": text, "url": _file_url(base, row["name"]), "metadata": meta}


def tool_read_file(base: str, args: dict[str, Any]) -> dict[str, Any]:
    name = str(args.get("name") or args.get("id") or "")
    offset = max(0, int(args.get("offset") or 0))
    length = max(1, min(int(args.get("length") or READ_DEFAULT), READ_MAX))
    _, row, ex = _text(name)
    if ex.path is None:
        return {"name": row["name"], "offset": 0, "text": "", "totalBytes": 0, "nextOffset": None, "done": True, "metadata": _meta(row, ex, 0)}
    total = ex.path.stat().st_size
    text, start, nxt = read_piece(ex.path, offset, length)
    done = nxt >= total
    return {"name": row["name"], "offset": start, "text": text, "totalBytes": total, "nextOffset": None if done else nxt, "done": done,
            "metadata": _meta(row, ex, total)}


RO = {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False}
TOOLS: list[dict[str, Any]] = [
    {"name": "search", "title": "Search files",
     "description": "Search the files by name and by the text inside them (PDF, Word, spreadsheets, slides, text; pictures when OCR is available). Returns matching files with an id to pass to fetch.",
     "inputSchema": {"type": "object", "properties": {"query": {"type": "string", "description": "Words to look for; every word must match."}}, "required": ["query"]},
     "annotations": RO, "run": tool_search},
    {"name": "fetch", "title": "Fetch a file",
     "description": "The text of one file by its id (from search or list_files), up to 100 KB of it. When metadata.truncated is true, read the rest with read_file from metadata.nextOffset.",
     "inputSchema": {"type": "object", "properties": {"id": {"type": "string", "description": "The file's id (its name)."}}, "required": ["id"]},
     "annotations": RO, "run": tool_fetch},
    {"name": "list_files", "title": "List files",
     "description": "The stored files with size, type and date. Filter by words in the name, sort, and page through with limit and offset.",
     "inputSchema": {"type": "object", "properties": {
         "query": {"type": "string", "description": "Words the name holds (any case)."},
         "sort": {"type": "string", "enum": ["newest", "oldest", "name", "largest", "smallest"]},
         "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 50},
         "offset": {"type": "integer", "minimum": 0, "default": 0}}},
     "annotations": RO, "run": tool_list_files},
    {"name": "read_file", "title": "Read a file in pieces",
     "description": "One piece of a file's text, so files of any size can be read: start at offset 0 and keep calling with offset=nextOffset until done is true. offset and length count bytes of the text.",
     "inputSchema": {"type": "object", "properties": {
         "name": {"type": "string", "description": "The file's name (its id)."},
         "offset": {"type": "integer", "minimum": 0, "default": 0},
         "length": {"type": "integer", "minimum": 1, "maximum": READ_MAX, "default": READ_DEFAULT}}, "required": ["name"]},
     "annotations": RO, "run": tool_read_file},
]
_BY_NAME = {t["name"]: t for t in TOOLS}


def tools_public() -> list[dict[str, Any]]:
    return [{k: v for k, v in t.items() if k != "run"} for t in TOOLS]


# ── JSON-RPC ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _err(mid: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": code, "message": message}}


def handle(msg: Any, base: str) -> dict[str, Any] | None:
    """One JSON-RPC message → its answer (None for a notification or a response)."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _err(None, -32600, "Invalid request")
    method, mid = msg.get("method"), msg.get("id")
    if not isinstance(method, str):
        return None  # a response to something we never sent
    if "id" not in msg:
        return None  # notifications/initialized, cancelled …
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
    if method == "initialize":
        want = params.get("protocolVersion")
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": want if want in PROTOCOLS else PROTOCOLS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "axf-files", "title": "Files", "version": "1.0.0"},
            "instructions": "The person's stored files. Use search to find files by name or content, fetch to read one, "
                            "list_files to browse, and read_file with nextOffset to read big files piece by piece. Read-only."}}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": tools_public()}}
    if method == "tools/call":
        name = params.get("name")
        tool = _BY_NAME.get(name if isinstance(name, str) else "")
        if not tool:
            return _err(mid, -32602, f"Unknown tool: {name}")
        args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        started = time.monotonic()
        try:
            data = tool["run"](base, args)
            _note(f"call {name}", True, started, "")
            return {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": _json(data)}], "structuredContent": data, "isError": False}}
        except (F.FilesError, ValueError, TypeError) as e:
            msg_ = e.message if isinstance(e, F.FilesError) else f"Bad arguments: {e}"
            _note(f"call {name}", False, started, msg_)
            return {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": msg_}], "isError": True}}
    if method in ("resources/list", "prompts/list"):
        return {"jsonrpc": "2.0", "id": mid, "result": {method.split("/")[0]: []}}
    return _err(mid, -32601, f"Method not found: {method}")


def _json(v: Any) -> str:
    import json
    return json.dumps(v, ensure_ascii=False)


def _note(op: str, ok: bool, started: float, detail: str) -> None:
    if _log_hook:
        _log_hook(op, ok, int((time.monotonic() - started) * 1000), detail)


def _unauthorized(base: str, error: str = "") -> JSONResponse:
    www = f'Bearer realm="files", resource_metadata="{base}/.well-known/oauth-protected-resource", scope="{oauth.SCOPE}"'
    if error:
        www += f', error="{error}"'
    return JSONResponse({"error": error or "unauthorized", "error_description": "Sign in through OAuth (see resource_metadata)."}, status_code=401,
                        headers={"WWW-Authenticate": www})


def _bearer(request: Request) -> str:
    a = request.headers.get("authorization", "")
    return a[7:].strip() if a[:7].lower() == "bearer " else ""


# ── routes (device router: no console token; OAuth here) ──────────────────────────────────────────────────────────

NO_STORE = {"cache-control": "no-store", "pragma": "no-cache"}


@router.post("/hello")
async def device_hello() -> JSONResponse:
    """The paired-device hello every plugin with device routes answers. This plugin pairs no device (ChatGPT signs in
    through OAuth at chatgpt/mcp), so a device token is refused with a wire error, never the wall's bare 401."""
    return JSONResponse({"error": {"code": "denied", "message": "no device pairs with this plugin: ChatGPT connects through OAuth at chatgpt/mcp"}},
                        status_code=403, headers=NO_STORE)


@router.post("/chatgpt/mcp")
async def mcp_post(request: Request) -> Response:
    base = base_url(request)
    tok = _bearer(request)
    if not tok:
        return _unauthorized(base)
    if not await run_in_threadpool(oauth.verify, tok):
        return _unauthorized(base, "invalid_token")
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse(_err(None, -32700, "Parse error"), status_code=400)
    if isinstance(body, list):
        if not body:
            return JSONResponse(_err(None, -32600, "Invalid request"), status_code=400)
        out = [r for r in [await run_in_threadpool(handle, m, base) for m in body] if r is not None]
    else:
        out = await run_in_threadpool(handle, body, base)
    if out is None or out == []:
        return Response(status_code=202)
    return JSONResponse(out, headers=NO_STORE)


@router.get("/chatgpt/mcp")
async def mcp_get(request: Request) -> Response:
    if not _bearer(request):
        return _unauthorized(base_url(request))
    return Response(status_code=405, headers={"allow": "POST"})


@router.delete("/chatgpt/mcp")
async def mcp_delete() -> Response:
    return Response(status_code=405, headers={"allow": "POST"})


@router.get("/chatgpt/.well-known/oauth-protected-resource")
@router.get("/chatgpt/mcp/.well-known/oauth-protected-resource")
async def protected_resource(request: Request) -> JSONResponse:
    return JSONResponse(oauth.resource_metadata(base_url(request)))


@router.get("/chatgpt/.well-known/oauth-authorization-server")
@router.get("/chatgpt/.well-known/openid-configuration")
async def server_metadata(request: Request) -> JSONResponse:
    return JSONResponse(oauth.server_metadata(base_url(request)))


def _oauth_error(e: oauth.OAuthError) -> JSONResponse:
    return JSONResponse(e.body(), status_code=e.status, headers=NO_STORE)


@router.post("/chatgpt/register")
async def register(request: Request) -> JSONResponse:
    try:
        meta = await request.json()
    except Exception:  # noqa: BLE001
        meta = None
    try:
        return JSONResponse(await run_in_threadpool(oauth.register, meta), status_code=201, headers=NO_STORE)
    except oauth.OAuthError as e:
        return _oauth_error(e)


_PAGE_HEADERS = {**NO_STORE, "x-frame-options": "DENY", "content-security-policy": "default-src 'none'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'"}


@router.get("/chatgpt/authorize")
async def authorize_page(request: Request) -> HTMLResponse:
    q = dict(request.query_params)
    try:
        req = oauth.check_request(q)
    except oauth.OAuthError as e:
        return HTMLResponse(oauth.page(None, q, e.description), status_code=400, headers=_PAGE_HEADERS)
    return HTMLResponse(oauth.page(req, q), headers=_PAGE_HEADERS)


@router.post("/chatgpt/authorize")
async def authorize_submit(request: Request) -> Response:
    form = {k: str(v) for k, v in (await request.form()).items()}
    try:
        req = oauth.check_request(form)
    except oauth.OAuthError as e:
        return HTMLResponse(oauth.page(None, form, e.description), status_code=400, headers=_PAGE_HEADERS)
    if form.get("decision") == "deny":
        return RedirectResponse(oauth.deny_redirect(req), status_code=303)
    who = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    try:
        url = await run_in_threadpool(oauth.approve, req, form.get("connect_code", ""), who)
    except oauth.OAuthError as e:
        return HTMLResponse(oauth.page(req, form, e.description), status_code=e.status, headers=_PAGE_HEADERS)
    return RedirectResponse(url, status_code=303)


def _basic(request: Request) -> str | None:
    a = request.headers.get("authorization", "")
    return a[6:].strip() if a[:6].lower() == "basic " else None


async def _form(request: Request) -> dict[str, str]:
    if "json" in request.headers.get("content-type", ""):
        try:
            b = await request.json()
            return {k: str(v) for k, v in b.items()} if isinstance(b, dict) else {}
        except Exception:  # noqa: BLE001
            return {}
    return {k: str(v) for k, v in (await request.form()).items()}


@router.post("/chatgpt/token")
async def token(request: Request) -> JSONResponse:
    try:
        return JSONResponse(await run_in_threadpool(oauth.token, await _form(request), _basic(request)), headers=NO_STORE)
    except oauth.OAuthError as e:
        return _oauth_error(e)


@router.post("/chatgpt/revoke")
async def revoke(request: Request) -> Response:
    try:
        await run_in_threadpool(oauth.revoke, await _form(request), _basic(request))
    except oauth.OAuthError as e:
        return _oauth_error(e)
    return Response(status_code=200, headers=NO_STORE)


# ── the console's setup routes (on the plugin's main router: console token) ───────────────────────────────────────

setup_router = APIRouter()
MCP_PATH = "/api/plugins/hub-chatgpt/device/chatgpt/mcp"  # the address from before the split (…/mcp-client/…) still answers: plugin.json deviceRouteAliases


@setup_router.get("/chatgpt")
async def setup() -> dict[str, Any]:
    origin = (os.environ.get("AXF_MCP_PUBLIC_URL") or "").rstrip("/")
    return {"path": MCP_PATH, "url": f"{origin}{MCP_PATH}" if origin else None, "scope": oauth.SCOPE,
            "tools": [{"name": t["name"], "title": t["title"], "description": t["description"]} for t in TOOLS],
            "extract": extract.capabilities(), "connections": await run_in_threadpool(oauth.connections)}


@setup_router.post("/chatgpt/connect-code")
async def connect_code() -> dict[str, Any]:
    return await run_in_threadpool(oauth.make_connect_code)


@setup_router.delete("/chatgpt/connections/{cid}")
async def disconnect(cid: str) -> dict[str, Any]:
    from fastapi import HTTPException
    if not await run_in_threadpool(oauth.disconnect, cid):
        raise HTTPException(404, f"No connection {cid}.")
    return {"disconnected": cid}
