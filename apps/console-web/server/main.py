"""
AXF Dev Console API — the Python half of the console.

FastAPI service that fronts the framework's build engine (framework/cli, Node) for the React console:
  GET  /api/health | catalog | tracker | libraries | boilerplates | boilerplates/items | modules | templates | ported-kits | project | terminal
  POST /api/status | project | boilerplates/save | init | validate | new-asset | new-module | new-demo | install | import-ui
  GET  /api/events        server-sent events: every engine log line as it happens (the console's output terminal follows it)
  GET|PUT /api/home/layout  the caller's Home cards layout (home-layout@1), kept on axHub (/projects/<project>/_data/home-cards/<user>.json)
  /                        the built console (apps/console-web/dist) when present

Run locally:  cd apps/console-web/server && pip install -r requirements.txt && uvicorn main:app --port 7090 --reload
Deploy:       the Dockerfile next to this file (Node 22 + Python 3.12) — Coolify builds it straight from the repo.
Config:       AXF_ROOT (repo root, default: ../../.. from here), AXF_TOKEN (optional bearer token for POST routes; the AXF_TOKEN line in AXF_TOKEN_FILE, default .axf-console/env, wins and is what POST /api/token/reset rewrites),
              AXF_STATE (where project/terminal state is kept, default: <root>/.axf-console/state.json)
"""
from __future__ import annotations

import asyncio
from starlette.concurrency import run_in_threadpool
import json
import os
import secrets
import string
import subprocess
import time
from pathlib import Path
from typing import Any

import fcntl
import pty
import threading
import signal
import struct
import termios
import zipfile
from io import BytesIO
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect, WebSocketException
from starlette.requests import HTTPConnection
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

import hmac as _hmac  # noqa: E402

import axf_framework  # noqa: E402,F401  (framework/python on sys.path: axf_server, axf_libs)
import wall  # noqa: E402  (server/wall.py: who is calling behind axHub's sign-in wall, on axf_server.wall)
from axf_server import github, storage  # noqa: E402
from axf_server.console_client import TokenFile  # noqa: E402
import readcache  # noqa: E402  (server/readcache.py: one shared cache per read source + a cap on node spawns)

readcache.install_spawn_guard()

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("AXF_ROOT", HERE.parent.parent.parent)).resolve()
RPC = ROOT / "framework" / "cli" / "engine-rpc.mjs"
STATE = Path(os.environ.get("AXF_STATE", ROOT / ".axf-console" / "state.json"))
# The console token. The saved env file (AXF_TOKEN_FILE, default .axf-console/env, written by install-console.sh and by
# a reset) wins over the AXF_TOKEN environment variable, so a reset from the panel survives container restarts.
TOKEN_FILE = Path(os.environ.get("AXF_TOKEN_FILE", ROOT / ".axf-console" / "env"))
_TOKEN = TokenFile(TOKEN_FILE, fallback=os.environ.get("AXF_TOKEN", ""), allow_bare=False)  # axf_server.console_client
_shells: set[WebSocket] = set()


def current_token() -> str:
    """The token every protected route checks; re-read whenever the env file changes."""
    return _TOKEN()


def _write_token(new: str) -> None:
    """Replace AXF_TOKEN in the env file (other lines kept), owner-only, atomically."""
    _TOKEN.write(new)
# The built console. The image keeps a copy outside /axf because install-console.sh mounts the host clone
# over /axf (dist/ is git-ignored, so the mount would hide the build). Prefer the repo build when it exists.
DIST = HERE.parent / "dist"
if not DIST.exists() and os.environ.get("AXF_CONSOLE_DIST"):
    DIST = Path(os.environ["AXF_CONSOLE_DIST"])

@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    console_context.server_loop = asyncio.get_running_loop()  # plugins run each other's routes on it, in-process
    async with _mcp.session_manager.run():  # the MCP endpoint's session manager (defined below)
        hub = globals().get("ALERTS")  # developer alerts (defined below): sources + phone delivery threads
        if hub:
            hub.start()
        cat = globals().get("APP_CATALOG")  # app catalog on axHub (defined below): files new CI APKs
        if cat:
            cat.start(int(os.environ.get("AXF_APP_CATALOG_EVERY", "600") or 600))
        try:
            yield
        finally:
            if hub:
                hub.stop()
            if cat:
                cat.stop()


app = FastAPI(title="GizmoX AI Studio API", version="0.2.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# Route prefixes of paired devices (plugin.json "deviceRoutes": true), filled when plugins load. A device holds no
# console token: its own bearer (a device token) is checked by the route itself, so the wall's token gate lets these
# paths through. Nothing else is exempt, and a disabled plugin's device routes still answer 404 (_plugin_guard).
DEVICE_ROUTE_PREFIXES: set[str] = set()


def _device_route(path: str) -> bool:
    return any(path.startswith(p) for p in DEVICE_ROUTE_PREFIXES)


@app.middleware("http")
async def _wall_token_gate(request: Request, call_next):  # type: ignore[no-untyped-def]
    """Behind axHub's sign-in wall, a request let through on a bearer header (X-Auth-Via: token, set by the hub; the
    proxy strips any client copy) must carry the real console token on every route, reads included."""
    if request.headers.get("x-auth-via") == "token" and not _device_route(request.url.path):
        tok = current_token()
        got = request.headers.get("authorization", "")
        if not tok or not _hmac.compare_digest(got.encode(), f"Bearer {tok}".encode()):
            return JSONResponse({"detail": "console token required (Authorization: Bearer AXF_TOKEN)"}, status_code=401)
    return await call_next(request)


@app.middleware("http")
async def _wall_user_gate(request: Request, call_next):  # type: ignore[no-untyped-def]
    """Behind the wall, a signed-in hub *user* (not an admin) reaches only what wall.user_may allows: the page, a few
    read-only framework routes and the routes of plugins they were granted. Default-deny for everything else."""
    if wall.malformed_session(request.headers):
        # The hub said "signed in" but the headers don't check out (bad signature, unknown name): never treat that as
        # anonymous. The real console token still works (e.g. while AXHUB_WALL_SECRET isn't set on the hub yet).
        tok = current_token()
        if not (tok and _token_ok(request, tok)):
            return JSONResponse({"detail": "sign-in not understood: sign in again at the hub, or use the console token"}, status_code=403)
    c = wall.wall_caller(request.headers)
    if c and not c.admin:
        path = request.url.path
        if not wall.user_may(c, request.method, path, WALL_USER_PLUGINS, USER_GRANTABLE_PLUGINS):
            return JSONResponse({"detail": "admins only: ask an admin to grant you this on the hub's users page"}, status_code=403)
        if request.method.upper() not in wall.SAFE_METHODS and not wall.same_origin(request):
            return JSONResponse({"detail": "cross-site request refused"}, status_code=403)
    return await call_next(request)


# Plugins whose plugin.json says "wallUsers": true (open to every signed-in user) or "userGrantable": true (an admin
# may grant it to a user: console.plugin.<folder>); filled when plugins load.
WALL_USER_PLUGINS: frozenset[str] = frozenset()
USER_GRANTABLE_PLUGINS: frozenset[str] = frozenset()
PANEL = ROOT / "deploy" / "panel" / "index.html"
GITHUB_REPO = os.environ.get("AXF_GITHUB_REPO", "MossesX/AmberX-AXF")
def _gh_token() -> str:
    """Read live: the systems check can save a new token into this process's environment."""
    return os.environ.get("GITHUB_TOKEN", "")

# ---------------------------------------------------------------- state + terminal

_state: dict[str, Any] = {"project": "", "terminal": [], "plugins": {}}
_subscribers: set[asyncio.Queue[dict[str, Any]]] = set()


def _load_state() -> None:
    saved = storage.read_json(STATE, {})
    if isinstance(saved, dict):
        _state.update(saved)


def _save_state() -> None:
    # atomic + 0600 (axf_server.storage); the folder keeps its mode (.axf-console is made by the installer)
    storage.write_json(STATE, {"project": _state["project"], "terminal": _state["terminal"][-500:], "plugins": _state.get("plugins", {})}, dir_mode=None if STATE.parent.is_dir() else storage.PRIVATE_DIR)


def log(channel: str, text: str, level: str = "info") -> None:
    """Append a terminal line and push it to every SSE subscriber."""
    line = {"at": int(time.time() * 1000), "channel": channel, "level": level, "text": text}
    _state["terminal"] = (_state["terminal"] + [line])[-2000:]
    for q in list(_subscribers):
        q.put_nowait(line)


_load_state()

# ---------------------------------------------------------------- engine bridge


def _data_watch() -> tuple[Path, ...]:
    """Files and folders whose change makes the engine's read ops stale (repo + hub copies of the shared data)."""
    hub = os.environ.get("AXF_DATA_DIR") or ""
    roots = [ROOT]
    if hub and hub != "off":
        roots.append(Path(hub))
    elif not hub:
        projects = Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects") / "amberx-axf" / "_data"
        if projects.is_dir():
            roots.append(projects)
    # the builds store is the axf-data tables (Pipeline 2.0): no store.json to watch; the folder still holds reports
    out: list[Path] = [ROOT / "_claude" / "builds"]
    for r in roots:
        out += [r / "framework" / "plan", r / "framework" / "plan" / "profiles.json", r / "framework" / "catalog", r / "builds"]
    return tuple(out)


DATA_WATCH = _data_watch()
# Read-only engine ops served from the shared cache: (seconds fresh, watch the data files?). Everything else is a
# write and drops the cache after it runs.
READ_OPS: dict[str, tuple[float, bool]] = {
    "catalog": (10, True), "tracker": (10, True), "libraries": (30, True), "plan": (5, True), "pending": (5, True),
    "build-queue": (5, True), "projects": (30, True), "project-rules": (30, True),
    "boilerplates": (60, False), "boilerplate-items": (60, False), "modules": (60, False), "templates": (60, False),
    "app-defaults": (60, False), "build-options": (60, False), "framework-assets": (60, False), "ported-kits": (60, False),
    "library-templates": (60, False),
}


def engine_read(op: str, channel: str = "engine", **args: Any) -> dict[str, Any]:
    """A read-only engine op through the shared cache: every client and card shares one node run per source."""
    ttl, watch = READ_OPS[op]
    key = f"engine:{op}:{json.dumps(args, sort_keys=True)}"
    return readcache.cached(key, lambda: engine(op, channel, **args), ttl=ttl, watch=DATA_WATCH if watch else ())


def engine(op: str, channel: str = "engine", **args: Any) -> dict[str, Any]:
    """Run one build-engine op through framework/cli/engine-rpc.mjs and mirror its log onto the terminal."""
    if op not in READ_OPS:
        readcache.invalidate("engine:")
        try:
            return _engine(op, channel, **args)
        finally:
            readcache.invalidate("engine:")
    return _engine(op, channel, **args)


def _engine(op: str, channel: str = "engine", **args: Any) -> dict[str, Any]:
    if not RPC.exists():
        raise HTTPException(500, f"build engine not found at {RPC} (set AXF_ROOT)")
    proc = subprocess.run(["node", str(RPC), op, json.dumps(args)], cwd=ROOT, capture_output=True, text=True, timeout=600)
    out = proc.stdout.strip().splitlines()
    try:
        result = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-800:] or "no output"}
    except json.JSONDecodeError:
        result = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-800:]}
    for l in result.get("log", []):
        log(channel, l.strip(), "note" if "note:" in l else "info")
    if not result.get("ok"):
        log(channel, result.get("error", "failed"), "error")
    return result


def _token_ok(request: HTTPConnection, tok: str) -> bool:
    got = request.headers.get("authorization") or ""
    return _hmac.compare_digest(got.encode(), f"Bearer {tok}".encode())


def _wall_admin(request: HTTPConnection) -> bool:
    """A browser signed in to axHub as an admin (only when the wall is on, see server/wall.py) counts as the token."""
    c = wall.wall_caller(request.headers)
    if not c or not c.admin:
        return False
    if not wall.same_origin(request):
        raise HTTPException(403, "cross-site request refused")
    request.state.axf_user = c
    return True


def _token_caller(request: HTTPConnection) -> Any:
    """Who a request that passed the token check is. The console's own page sends its stored token on every call, so a
    browser signed in to axHub as an admin carries both: that request is the admin's own session (owner-only settings
    and veto passes key on it), not the shared token that sessions, MCP and voice use. Signed wall headers only count
    from the console's own origin; anything else stays the token caller."""
    c = wall.wall_caller(request.headers)
    if c is not None and c.admin and wall.same_origin(request):
        return c
    return wall.TOKEN_CALLER


def auth(request: Request) -> None:
    tok = current_token()
    if not tok or _token_ok(request, tok):
        request.state.axf_user = _token_caller(request)
        return
    if _wall_admin(request):
        return
    raise HTTPException(401, "unauthorized")


def ok_or_500(r: dict[str, Any]) -> dict[str, Any]:
    if not r.get("ok"):
        return JSONResponse(r, status_code=500)  # type: ignore[return-value]
    return r


# ---------------------------------------------------------------- reads


def _appearance_hub(hub: str) -> str:
    """Where the look comes from: always axHub (Brett, Nov 1 2026: "The apps should only get appearance from axhub
    period"). The wall's hub, or AXF_APPEARANCE_HUB when set. The old fallbacks that ran the console on local settings
    (wall turned off, a hub without a data server) are gone: no hub = the waiting screen. AXF_APPEARANCE_HUB=off is
    kept only for offline screenshot runs on a dev checkout (rebuild-shots.mjs), never on the VPS."""
    explicit = os.environ.get("AXF_APPEARANCE_HUB", "").strip().rstrip("/")
    return explicit or hub


@app.get("/api/me")
def me(request: Request) -> dict[str, Any]:
    """Who this browser is: a signed-in hub user/admin (wall on), the console token, or an open console (no wall)."""
    hub = os.environ.get("AXF_WALL_HUB", "https://axhub.amberxai.com").rstrip("/")
    # The look + settings come from the hub's data server, always (Nov 1 2026). Same hub as the wall unless
    # AXF_APPEARANCE_HUB says otherwise ("off" only for offline screenshot runs on a dev checkout).
    appearance_hub = _appearance_hub(hub)
    c = wall.wall_caller(request.headers)
    if c:
        return {"wall": True, "hub": hub, "appearanceHub": appearance_hub, "user": c.public(), "admin": c.admin, "role": wall.ui_role(c),
                "themes": c.can(wall.THEMES_PERM), "grantable": sorted(USER_GRANTABLE_PLUGINS), "open": sorted(WALL_USER_PLUGINS),
                "plugins": sorted(f for f in PLUGINS if wall.plugin_granted(c, f, WALL_USER_PLUGINS, USER_GRANTABLE_PLUGINS))}
    tok = current_token()
    via_token = bool(tok) and _token_ok(request, tok)
    return {"wall": wall.trusted(), "hub": hub, "appearanceHub": appearance_hub, "user": None, "admin": via_token or not tok, "role": "admin" if (via_token or not tok) else None,
            "themes": True, "grantable": sorted(USER_GRANTABLE_PLUGINS), "open": sorted(WALL_USER_PLUGINS), "plugins": sorted(PLUGINS)}


@app.get("/api/health")
def health(request: Request) -> dict[str, Any]:
    c = wall.wall_caller(request.headers)
    if c and not c.admin:  # no host paths for hub users
        return {"ok": True, "axf": "console-api@1", "engine": RPC.exists()}
    return {"ok": True, "axf": "console-api@1", "root": str(ROOT), "engine": RPC.exists(), "project": _state["project"]}


@app.get("/api/perf", dependencies=[Depends(auth)])
def perf() -> dict[str, Any]:
    """Shared read cache + node spawn counters (server/readcache.py): how many reads were served without a process."""
    return readcache.stats()


@app.get("/api/catalog")
def catalog() -> Any:
    return engine_read("catalog")


@app.get("/api/tracker")
def tracker() -> Any:
    return engine_read("tracker")


@app.get("/api/libraries")
def libraries() -> Any:
    return engine_read("libraries")


@app.get("/api/boilerplates")
def boilerplates() -> Any:
    return engine_read("boilerplates")


@app.get("/api/boilerplates/items")
def boilerplate_items() -> Any:
    return engine_read("boilerplate-items")


BP_SHOT_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}


def boilerplate_shot(bid: str, name: str) -> Path | None:
    """A boilerplate screenshot (boilerplate@1 `screenshots[].file`): framework/boilerplates/<id>/screenshots/<name>.
    Plain names and raster images only (no SVG: it can carry script), never a link or anything outside that folder."""
    import re
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", bid) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}", name) or ".." in name:
        return None
    if Path(name).suffix.lower() not in BP_SHOT_TYPES:
        return None
    base = (ROOT / "framework" / "boilerplates" / bid / "screenshots").resolve()
    f = base / name
    if f.is_symlink() or not f.is_file() or f.resolve().parent != base or f.stat().st_size > 5_000_000:
        return None
    return f


@app.get("/api/boilerplates/{bid}/screenshots/{name}")
def boilerplate_screenshot(bid: str, name: str) -> Any:
    f = boilerplate_shot(bid, name)
    if f is None:
        raise HTTPException(404, "no such screenshot")
    return FileResponse(f, media_type=BP_SHOT_TYPES[f.suffix.lower()], headers={"cache-control": "private, max-age=300", "x-content-type-options": "nosniff"})


@app.get("/api/plugin-index")
def plugin_index() -> Any:
    """framework/catalog/plugins.json (plugin-index@1): planned framework plugins. Built ones come from their manifests."""
    f = ROOT / "framework" / "catalog" / "plugins.json"
    try:
        return json.loads(f.read_text())
    except (OSError, ValueError):
        return {"$axf": "plugin-index@1", "items": []}


@app.get("/api/modules")
def modules() -> Any:
    return engine_read("modules")


@app.get("/api/templates")
def templates() -> Any:
    return engine_read("templates")


@app.get("/api/app-defaults")
def app_defaults() -> Any:
    """framework/app-defaults.json (app-defaults@1) + what the chrome can do (hideable types, widget hosts, enums): for designers."""
    return engine_read("app-defaults")


@app.get("/api/build-options")
def build_options() -> Any:
    """The build options registry (--switches): what `init` accepts as `options`."""
    return engine_read("build-options")


@app.get("/api/framework-assets")
def framework_assets(template: str | None = None) -> Any:
    """Assets a new app can start from, per type (plus the template's extra assets): what `init` accepts as `slots`."""
    if template is not None and not _re.fullmatch(r"[a-z0-9-]{1,40}", template):
        raise HTTPException(400, "bad template id")
    return engine_read("framework-assets", template=template) if template else engine_read("framework-assets")


@app.get("/api/ported-kits")
def ported_kits() -> Any:
    return engine_read("ported-kits")


@app.get("/api/library-templates")
def library_templates() -> Any:
    return engine_read("library-templates")


@app.get("/api/plan")
def plan() -> Any:
    return engine_read("plan")


@app.post("/api/plan/feature", dependencies=[Depends(auth)])
async def plan_feature(request: Request) -> Any:
    body = await request.json()
    return ok_or_500(engine("plan-upsert", "plan", feature=body.get("feature"), note=body.get("note")))


@app.post("/api/plan/delete", dependencies=[Depends(auth)])
async def plan_delete(request: Request) -> Any:
    body = await request.json()
    return ok_or_500(engine("plan-delete", "plan", id=body.get("id")))


@app.post("/api/plan/media", dependencies=[Depends(auth)])
async def plan_media(request: Request) -> Any:
    body = await request.json()
    return ok_or_500(engine("plan-media", "plan", id=body.get("id"), dataUrl=body.get("dataUrl")))


@app.post("/api/plan/rebuild", dependencies=[Depends(auth)])
def plan_rebuild() -> Any:
    return ok_or_500(engine("plan-rebuild", "plan"))


@app.get("/api/pending")
def pending() -> Any:
    """The pending build list (framework/plan/pending.json, pending@1): builds parked until their model is available."""
    return engine_read("pending")


@app.get("/api/builds/{build_id}/origin")
def build_origin(build_id: str) -> Any:
    """What Brett said that started a build (build-origin@1, framework/cli/build-origin.mjs): any view that names a build reads it here."""
    if len(build_id) > 80 or not build_id.replace("-", "").replace(".", "").replace("_", "").replace(":", "").replace("/", "").isalnum():
        raise HTTPException(400, "not a build id")
    proc = subprocess.run(["node", str(ROOT / "framework" / "cli" / "build-origin.mjs"), "get", build_id, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=30)
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-400:]}
    if not res.get("ok"):
        raise HTTPException(404, str(res.get("error", "no build")))
    return res


@app.post("/api/pending", dependencies=[Depends(auth)])
async def pending_act(request: Request) -> Any:
    """One change: {action: add|update|status|note|sub|remove, ...} — see framework/plan/pending-core.mjs."""
    body = await request.json()
    return ok_or_500(engine("pending-act", "pending", change=body))


# ---------------------------------------------------------------- Standards: project manifests + their rules


@app.get("/api/standards/projects")
def standards_projects() -> Any:
    """Every project in the repo (project.manifest.json, project-manifest@1) with its validation result."""
    return ok_or_500(engine_read("projects", "standards"))


@app.get("/api/standards/rules")
def standards_rules() -> Any:
    """The project-manifest rules in force (framework/schemas/project-rules.json, shared copy) and the framework's own."""
    return ok_or_500(engine_read("project-rules", "standards"))


@app.post("/api/standards/rules", dependencies=[Depends(auth)])
async def standards_rules_save(request: Request) -> Any:
    """Save the rules ({rules}). Refused when a locked rule is removed or changed, or a rule is malformed."""
    body = await _body(request)
    return ok_or_500(await run_in_threadpool(engine, "project-rules-save", "standards", rules=body.get("rules")))


@app.post("/api/standards/validate", dependencies=[Depends(auth)])
async def standards_validate(request: Request) -> Any:
    """Validate {dir} (a project in the repo) or {manifest} (an edited manifest, optionally against draft {rules})."""
    body = await _body(request)
    args = {k: body[k] for k in ("dir", "manifest", "rules") if k in body}
    return ok_or_500(await run_in_threadpool(engine, "project-validate", "standards", **args))


@app.get("/api/build-queue")
def build_queue() -> Any:
    return ok_or_500(engine_read("build-queue", "build"))


async def _body(request: Request) -> dict[str, Any]:
    try:
        b = await request.json()
        return b if isinstance(b, dict) else {}
    except Exception:  # noqa: BLE001 — empty body is fine
        return {}


@app.post("/api/build-queue/sync", dependencies=[Depends(auth)])
async def build_sync(request: Request) -> Any:
    return ok_or_500(engine("build-sync", "build", **await _body(request)))


@app.post("/api/build-queue/order", dependencies=[Depends(auth)])
async def build_order(request: Request) -> Any:
    return ok_or_500(engine("build-reorder", "build", **await _body(request)))


@app.post("/api/build-queue/reprocess", dependencies=[Depends(auth)])
async def build_reprocess(request: Request) -> Any:
    return ok_or_500(engine("build-reprocess", "build", **await _body(request)))


@app.post("/api/build-queue/step", dependencies=[Depends(auth)])
async def build_step(request: Request) -> Any:
    return ok_or_500(engine("build-step", "build", **await _body(request)))


@app.post("/api/build-queue/steps", dependencies=[Depends(auth)])
async def build_steps(request: Request) -> Any:
    """Build-time estimate + small steps of one queue step (small-steps rule, Oct 21 2026):
    {id, estimate?} | {id, steps: [{text, estimate?, done?}]} | {id, add: {text, estimate?}} | {id, index, done?|text?|stepEstimate?} | {id, removeIndex}."""
    return ok_or_500(engine("build-steps", "build", **await _body(request)))


def _project_name() -> str:
    """The repo's project name from project.manifest.json (its folder in the hub's /projects)."""
    try:
        name = json.loads((ROOT / "project.manifest.json").read_text()).get("name")
        return name if isinstance(name, str) and name else "amberx-axf"
    except Exception:
        return "amberx-axf"


def _persist_root() -> Path | None:
    """The folder holding this project's shared data (mirrors framework/cli/persist.mjs), or None = the repo."""
    exact = os.environ.get("AXF_DATA_DIR")
    if exact is not None:
        return Path(exact) if exact and exact != "off" else None
    legacy = os.environ.get("AXF_PERSIST_DIR")
    if legacy is not None:
        return Path(legacy) / os.environ.get("AXF_PERSIST_REPO", _project_name()) if legacy and legacy != "off" else None
    projects = Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects")
    if projects.is_dir():
        return projects / _project_name() / "_data"
    old = Path("/opt/axhub/persist") / _project_name()
    return old if old.is_dir() else None


# Build profiles (build-profiles@1): which copy of the work data (pending, plan + media, queue, status, tracker) is in force.
import build_profiles  # noqa: E402

PROFILES = build_profiles.BuildProfiles(ROOT, _persist_root)
PROFILES_CLI = ROOT / "framework" / "cli" / "profiles.mjs"
# Every change framework/cli/profiles.mjs takes through `act`. The Build profiles plugin's router declares the same
# set as commands (REST /api/control, MCP, CLI); this route stays for the console's own page and banner chip.
PROFILE_ACTIONS = ("select", "create", "update", "duplicate", "merge", "move-builds", "archive", "unarchive", "remove", "restore", "cleanup")


def _plan_media_dir() -> Path:
    return PROFILES.data_path("framework/plan/media/").resolve()


def _profiles_cli(*args: str) -> dict[str, Any]:
    proc = subprocess.run(["node", str(PROFILES_CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=60)
    out = proc.stdout.strip().splitlines()
    try:
        return json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}


@app.get("/api/profiles")
def profiles_state() -> Any:
    """Build profiles (build-profiles@1): every profile with its counts, the saved pick (`active`) and the one in force."""
    return ok_or_500(_profiles_cli("state"))


@app.post("/api/profiles", dependencies=[Depends(auth)])
async def profiles_act(request: Request) -> Any:
    """One change: {action: select|create|update|duplicate|merge|move-builds|archive|unarchive|remove|restore|cleanup, ...}
    — see framework/cli/profiles.mjs. Deleting a profile's data (purge) is not taken here: it is owner-only and goes
    through the plugin's own route (/api/plugins/<plugin>/purge) or its confirmed command."""
    body = await request.body()
    if len(body) > 16 * 1024:
        raise HTTPException(413, "change too large")
    try:
        change = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "not JSON")
    if not isinstance(change, dict) or change.get("action") not in PROFILE_ACTIONS:
        raise HTTPException(400, "action must be one of " + ", ".join(PROFILE_ACTIONS))
    res = _profiles_cli("act", json.dumps(change))
    for line in res.get("log", []) if isinstance(res, dict) else []:
        log("profiles", line)
    if not res.get("ok"):
        raise HTTPException(400, res.get("error", "failed"))
    return res


# Projects (projects@1, framework/cli/projects.mjs): workspaces with their own builds, notes, to-dos and plans. Each
# owns a build profile; the active project = the active profile's project (one switch for every list).
PROJECTS_CLI = ROOT / "framework" / "cli" / "projects.mjs"
import projects as projects_mod  # noqa: E402

PROJECTS = projects_mod.Projects(ROOT, _persist_root, PROFILES.active)
PROJECT_ACTIONS = ("select", "create", "update", "archive", "unarchive", "delete")


def _projects_cli(*args: str, actor: str = "console") -> dict[str, Any]:
    env = {**os.environ, "AXF_ACTOR": actor}
    proc = subprocess.run(["node", str(PROJECTS_CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=60, env=env)
    out = proc.stdout.strip().splitlines()
    try:
        return json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}


@app.get("/api/projects")
def projects_state() -> Any:
    """Projects (projects@1): every project with its builds count, and the active one."""
    return ok_or_500(_projects_cli("state"))


@app.post("/api/projects", dependencies=[Depends(auth)])
async def projects_act(request: Request) -> Any:
    """One change: {action: select|create|update|archive|unarchive|delete, id?, name?, description?, confirm?}.
    archive and delete need confirm = the project id; the main project (AmberX AXF) can't be archived or deleted."""
    body = await request.body()
    if len(body) > 16 * 1024:
        raise HTTPException(413, "change too large")
    try:
        change = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "not JSON")
    if not isinstance(change, dict) or change.get("action") not in PROJECT_ACTIONS:
        raise HTTPException(400, "action must be one of " + ", ".join(PROJECT_ACTIONS))
    res = _projects_cli("act", json.dumps(change))
    for line in res.get("log", []) if isinstance(res, dict) else []:
        log("projects", line)
    if not res.get("ok"):
        raise HTTPException(400, res.get("error", "failed"))
    return res


@app.get("/plan-media/{name}")
def plan_media_file(name: str) -> FileResponse:
    media = _plan_media_dir()
    f = (media / name).resolve()
    if not str(f).startswith(str(media)) or not f.is_file():
        raise HTTPException(404, "not found")
    return FileResponse(f)


# Home cards (card@1 + home-layout@1, framework/core/engines/card-rules.mjs): each signed-in user's Home layout (their
# cards, order, sizes, hidden ones, dismissed suggestions) kept on axHub at /projects/<project>/_data/home-cards/<user>.json
# where /projects is mounted (the repo's .axf-console/home-cards/ otherwise). The console token and hub admins are the
# owner. The engine normalises the layout on both sides; the server only keeps it.
HOME_LAYOUT_MAX = 256 * 1024


def _home_dir() -> tuple[Path, str]:
    root = _persist_root()
    return ((root / "home-cards"), "hub") if root else ((ROOT / ".axf-console" / "home-cards"), "local")


def _home_user(request: Request) -> str:
    u = getattr(request.state, "axf_user", None)
    if u is None or getattr(u, "admin", False) or u is wall.TOKEN_CALLER:
        return "owner"
    name = "".join(ch if ch.isalnum() or ch in "-_." else "-" for ch in str(getattr(u, "name", "") or "")).strip("-.")[:64]
    return f"user-{name}" if name else "owner"


@app.get("/api/home/layout", dependencies=[Depends(auth)])
def home_layout_get(request: Request) -> dict[str, Any]:
    d, where = _home_dir()
    user = _home_user(request)
    f = d / f"{user}.json"
    try:
        layout = json.loads(f.read_text()) if f.is_file() else None
    except (OSError, ValueError):
        layout = None
    return {"layout": layout if isinstance(layout, dict) else None, "user": user, "where": where}


@app.put("/api/home/layout", dependencies=[Depends(auth)])
async def home_layout_put(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > HOME_LAYOUT_MAX:
        raise HTTPException(413, "the Home layout is too big")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "not JSON")
    layout = body.get("layout") if isinstance(body, dict) else None
    if not isinstance(layout, dict) or layout.get("$axf") != "home-layout@1":
        raise HTTPException(400, "layout must be a home-layout@1 object")
    d, where = _home_dir()
    user = _home_user(request)
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f".{user}.json.tmp"
    tmp.write_text(json.dumps({**layout, "savedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, indent=1))
    tmp.replace(d / f"{user}.json")
    return {"ok": True, "user": user, "where": where}


@app.get("/api/project")
def project() -> dict[str, Any]:
    return {"dir": _state["project"]}


@app.get("/api/terminal")
def terminal(since: int = 0) -> dict[str, Any]:
    return {"lines": [l for l in _state["terminal"] if l["at"] > since]}


@app.get("/api/events")
async def events() -> StreamingResponse:
    """Server-sent events: one `data:` line per terminal line as the engine produces it."""
    q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    _subscribers.add(q)

    async def gen():
        try:
            yield "retry: 3000\n\n"
            while True:
                try:
                    line = await asyncio.wait_for(q.get(), timeout=25)
                    yield f"data: {json.dumps(line)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            _subscribers.discard(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-store"})


# ---------------------------------------------------------------- writes


@app.post("/api/project", dependencies=[Depends(auth)])
async def set_project(request: Request) -> dict[str, Any]:
    body = await request.json()
    _state["project"] = str(body.get("dir", "")).strip()
    _save_state()
    log("console", f"project: {_state['project'] or '(none)'}")
    return {"ok": True, "dir": _state["project"]}


@app.post("/api/status", dependencies=[Depends(auth)])
async def set_status(request: Request) -> Any:
    body = await request.json()
    return ok_or_500(engine("status", "tracker", **body))


@app.post("/api/boilerplates/save", dependencies=[Depends(auth)])
async def save_boilerplate(request: Request) -> Any:
    body = await request.json()
    return ok_or_500(engine("boilerplate-save", "boilerplates", boilerplate=body))


def _op(name: str, channel: str):
    async def handler(request: Request) -> Any:
        body = await request.json()
        log(channel, f"▶ {name} {json.dumps({k: v for k, v in body.items() if k != 'params'})[:200]}")
        r = engine(name, channel, **body)
        if r.get("ok"):
            log(channel, f"✓ {name} done", "ok")
        _save_state()
        return ok_or_500(r)

    return handler


for _name, _channel in [("new-library", "libraries"), ("compile-library", "libraries"), ("port-library", "libraries"), ("remove-library", "libraries"), ("init", "init"), ("validate", "validate"), ("new-asset", "assets"), ("options", "assets"), ("new-module", "build"), ("new-demo", "build"), ("install", "install"), ("import-ui", "import")]:
    app.add_api_route(f"/api/{_name}", _op(_name, _channel), methods=["POST"], dependencies=[Depends(auth)])


# ---------------------------------------------------------------- dev servers (control panel)

NODE = "node"
SERVER_DEFS: dict[str, dict[str, Any]] = {
    "console-api": {"label": "Console API (this service)", "port": int(os.environ.get("PORT", "7090")), "cmd": None, "cwd": ".", "url": "/", "note": "FastAPI + build engine; always on while you can read this"},
    "axf-dev": {"label": "axf dev — live-reload assets to devices", "port": 7070, "cmd": [NODE, "framework/cli/axf.mjs", "dev", "{project}", "--port", "7070"], "cwd": ".", "url": "http://{host}:7070/", "note": "watches the open project's assets; devices long-poll /events"},
    "axf-serve": {"label": "axf serve — Node HTTP build driver", "port": 7080, "cmd": [NODE, "framework/cli/axf.mjs", "serve", "--port", "7080"], "cwd": ".", "url": "http://{host}:7080/health", "note": "the Android console's build-engine endpoint"},
    "console-dev": {"label": "Web console — Vite dev server", "port": 5173, "cmd": ["npm", "run", "dev", "--", "--host", "--port", "5173"], "cwd": "apps/console-web", "url": "http://{host}:5173/", "note": "hot reload for the React console (proxies /api here)"},
    "demo-preview": {"label": "Web demo — vite preview", "port": 4173, "cmd": ["npx", "vite", "preview", "--host", "--port", "4173"], "cwd": "apps/demo", "url": "http://{host}:4173/", "note": "serves apps/demo/dist (run npm run build first)"},
    "next-dev": {"label": "Open project — next dev", "port": 3000, "cmd": ["npm", "run", "dev", "--", "--port", "3000"], "cwd": "{project}", "url": "http://{host}:3000/", "note": "only for next-ts projects"},
}
_procs: dict[str, subprocess.Popen[bytes]] = {}
_proc_logs: dict[str, list[str]] = {}


def _port_open(port: int) -> bool:
    import socket
    with socket.socket() as sck:
        sck.settimeout(0.2)
        return sck.connect_ex(("127.0.0.1", port)) == 0


def _server_row(sid: str, request: Request | None = None) -> dict[str, Any]:
    d = SERVER_DEFS[sid]
    proc = _procs.get(sid)
    running = proc is not None and proc.poll() is None
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost").split(":")[0] if request else "localhost"
    managed = d["cmd"] is not None
    return {"id": sid, "label": d["label"], "port": d["port"], "note": d["note"], "managed": managed, "running": running or (not managed), "listening": _port_open(d["port"]),
            "pid": proc.pid if running else None, "url": d["url"].replace("{host}", host), "cwd": d["cwd"].replace("{project}", _state["project"] or "apps/console-web"),
            "command": " ".join(d["cmd"]).replace("{project}", _state["project"] or "apps/console-web") if managed else "uvicorn main:app --port 7090", "log": _proc_logs.get(sid, [])[-40:]}


def _pump(sid: str, proc: subprocess.Popen[bytes]) -> None:
    import threading

    def run() -> None:
        assert proc.stdout
        for raw in iter(proc.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            _proc_logs.setdefault(sid, []).append(line)
            _proc_logs[sid] = _proc_logs[sid][-400:]
            log(f"server:{sid}", line)
        log(f"server:{sid}", f"exited with code {proc.wait()}", "warn" if proc.returncode else "info")

    threading.Thread(target=run, daemon=True).start()


@app.get("/api/servers")
def servers(request: Request) -> dict[str, Any]:
    return {"servers": [_server_row(sid, request) for sid in SERVER_DEFS], "project": _state["project"]}


@app.post("/api/servers/{sid}/start", dependencies=[Depends(auth)])
def server_start(sid: str, request: Request) -> dict[str, Any]:
    d = SERVER_DEFS.get(sid)
    if not d or d["cmd"] is None:
        raise HTTPException(400, "not a managed server")
    if (p := _procs.get(sid)) and p.poll() is None:
        return {"ok": True, "server": _server_row(sid, request), "note": "already running"}
    project = _state["project"] or "apps/console-web"
    cmd = [c.replace("{project}", project) for c in d["cmd"]]
    cwd = ROOT / d["cwd"].replace("{project}", project)
    if not cwd.exists():
        raise HTTPException(400, f"{cwd} does not exist (open a project first?)")
    proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    _procs[sid] = proc
    _proc_logs[sid] = []
    _pump(sid, proc)
    log(f"server:{sid}", f"▶ started pid {proc.pid}: {' '.join(cmd)} (in {d['cwd']})", "ok")
    return {"ok": True, "server": _server_row(sid, request)}


@app.post("/api/servers/{sid}/stop", dependencies=[Depends(auth)])
def server_stop(sid: str, request: Request) -> dict[str, Any]:
    proc = _procs.get(sid)
    if not proc or proc.poll() is not None:
        return {"ok": True, "server": _server_row(sid, request), "note": "not running"}
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        proc.wait(timeout=5)
    except Exception:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            pass
    log(f"server:{sid}", "■ stopped", "warn")
    return {"ok": True, "server": _server_row(sid, request)}


# ---------------------------------------------------------------- console token reset


@app.post("/api/token/reset")
async def token_reset(request: Request) -> Response:
    """Issue a new console token. Needs the current one; the old one stops working at once (API, /mcp, plugin
    routes, terminal) and open terminal sessions are closed. The new token is returned once and saved in the env file."""
    if not current_token():
        raise HTTPException(409, "no token is set on this server; run deploy/install-console.sh to set one")
    auth(request)
    body = await _body(request)
    if body.get("confirm") != "reset":
        raise HTTPException(400, 'send {"confirm": "reset"} to reset the token')
    alphabet = string.ascii_letters + string.digits
    new = "".join(secrets.choice(alphabet) for _ in range(32))
    try:
        _write_token(new)
    except OSError as e:
        raise HTTPException(500, f"could not save the new token in {TOKEN_FILE}: {e.strerror}")
    for ws in list(_shells):
        try:
            await ws.close(code=4401)
        except Exception:
            pass
    log("auth", "console token reset; the old token no longer works", "warn")
    return JSONResponse({"ok": True, "token": new, "savedIn": ".axf-console/env"}, headers={"cache-control": "no-store"})


# ---------------------------------------------------------------- embedded terminal (WebSocket ↔ pty)


@app.websocket("/api/shell")
async def shell(ws: WebSocket) -> None:
    """A real shell on this host for the control panel's terminal. Protected by AXF_TOKEN (?token=…) when set."""
    tok = current_token()
    c = wall.wall_caller(ws.headers)
    # host shell: never for hub users, and never open (no token) once the console trusts the wall
    if (c and not c.admin) or (not tok and wall.trusted()) or (tok and ws.query_params.get("token") != tok):
        await ws.close(code=4401)
        return
    await ws.accept()
    _shells.add(ws)
    pid, fd = pty.fork()
    if pid == 0:  # child
        os.chdir(ROOT)
        os.environ["TERM"] = "xterm-256color"
        os.execvp(os.environ.get("AXF_SHELL", "bash"), [os.environ.get("AXF_SHELL", "bash"), "-l"])
    log("shell", f"terminal session opened (pid {pid})")
    loop = asyncio.get_running_loop()
    out: asyncio.Queue[bytes] = asyncio.Queue()

    def readable() -> None:  # event-driven: no executor thread polling the pty twice a second per open shell
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            loop.remove_reader(fd)
        out.put_nowait(data)

    async def pump() -> None:
        try:
            while data := await out.get():
                await ws.send_bytes(data)
            await ws.close()  # the shell exited: end the session instead of leaving a dead socket open
        except Exception:
            pass

    loop.add_reader(fd, readable)
    task = asyncio.create_task(pump())
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if (txt := msg.get("text")) is not None:
                if txt.startswith("\x00resize:"):
                    try:
                        cols, rows = (int(x) for x in txt[8:].split(","))
                        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                    except Exception:
                        pass
                else:
                    os.write(fd, txt.encode())
            elif (data := msg.get("bytes")) is not None:
                os.write(fd, data)
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
    finally:
        _shells.discard(ws)
        task.cancel()
        loop.remove_reader(fd)
        try:
            os.kill(pid, signal.SIGHUP)
        except Exception:
            pass
        os.close(fd)
        threading.Thread(target=_reap_shell, args=(pid,), name=f"shell-reap-{pid}", daemon=True).start()
        log("shell", "terminal session closed")


def _reap_shell(pid: int, grace_s: float = 5.0) -> None:
    """Collect a closed terminal's shell so it never lingers as a zombie, and kill it if it ignored the hang-up."""
    deadline = time.monotonic() + grace_s
    while time.monotonic() < deadline:
        try:
            if os.waitpid(pid, os.WNOHANG)[0]:
                return
        except ChildProcessError:
            return
        time.sleep(0.2)
    try:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    except (ProcessLookupError, ChildProcessError):
        pass


# ---------------------------------------------------------------- releases (CI artifacts: APK, maven repo, console dist)

_releases_cache: dict[str, Any] = {"at": 0.0, "data": None}


# lib-github: token only to api.github.com (an `artifacts_url` elsewhere is refused), API redirects never followed,
# artifact zips follow GitHub's redirect without the token (https only, 5 hops), size caps.
GH = github.GitHubClient(_gh_token, user_agent="axf-console", timeout=20)
RELEASE_MAX = 500 * 1024 * 1024


def _gh(path: str) -> Any:
    """GitHub API GET; anonymous when no token is set (public repos)."""
    return GH.get(path, auth_required=False)


@app.get("/api/releases")
def releases() -> dict[str, Any]:
    """Latest successful CI run of the Android workflow + its artifacts, with direct download routes (needs GITHUB_TOKEN to proxy the zips)."""
    if time.time() - _releases_cache["at"] < 60 and _releases_cache["data"]:
        return _releases_cache["data"]
    try:
        runs = _gh(github.repo_path(GITHUB_REPO, "actions", "workflows", "android.yml", "runs", query={"status": "success", "per_page": 1}))["workflow_runs"]
        if not runs:
            return {"ok": False, "error": "no successful run yet"}
        run = runs[0]
        arts = _gh(run["artifacts_url"])["artifacts"]
        data = {"ok": True, "repo": GITHUB_REPO, "run": {"id": run["id"], "sha": run["head_sha"][:7], "message": run["head_commit"]["message"].split("\n")[0], "at": run["updated_at"], "url": run["html_url"]},
                "artifacts": [{"id": a["id"], "name": a["name"], "size": a["size_in_bytes"], "expires": a["expires_at"], "download": f"/api/releases/download/{a['id']}/{a['name']}", "proxied": bool(_gh_token())} for a in arts],
                "packages": f"https://github.com/{GITHUB_REPO}/packages", "actions": f"https://github.com/{GITHUB_REPO}/actions/workflows/android.yml"}
        _releases_cache.update(at=time.time(), data=data)
        return data
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e), "actions": f"https://github.com/{GITHUB_REPO}/actions/workflows/android.yml"}


@app.get("/api/releases/download/{artifact_id}/{name}")
def release_download(artifact_id: int, name: str) -> Response:
    """Proxies a CI artifact (GitHub requires a token for artifact zips); single-file artifacts like the APK are unzipped."""
    if not _gh_token():
        raise HTTPException(403, "set GITHUB_TOKEN on the API to download CI artifacts directly; otherwise use the run page")
    # GitHub answers with a redirect to blob storage: lib-github follows it without the token.
    try:
        blob = GH.download(github.repo_path(GITHUB_REPO, "actions", "artifacts", artifact_id, "zip"), max_bytes=RELEASE_MAX, timeout=120)
    except github.GitHubError as e:
        raise HTTPException(502, f"GitHub answered {e.status or 'nothing'} for that artifact") from None
    try:
        z = zipfile.ZipFile(BytesIO(blob))
    except zipfile.BadZipFile:
        raise HTTPException(502, "that artifact isn't a zip") from None
    files = [n for n in z.namelist() if not n.endswith("/")]
    if len(files) == 1:
        fname = files[0].split("/")[-1]
        try:
            _n, data = github.zip_member(blob, lambda n: n == files[0], RELEASE_MAX)  # unzipped size capped too
        except github.GitHubError as e:
            raise HTTPException(502, str(e)) from None
        return Response(data, media_type="application/vnd.android.package-archive" if fname.endswith(".apk") else "application/octet-stream", headers={"content-disposition": f'attachment; filename="{fname}"'})
    return Response(blob, media_type="application/zip", headers={"content-disposition": f'attachment; filename="{name}.zip"'})


@app.get("/panel")
def panel() -> HTMLResponse:
    """The server control panel (deploy/panel/index.html) — same origin, so its terminal and server controls are live."""
    if not PANEL.exists():
        raise HTTPException(404, "deploy/panel/index.html missing")
    return HTMLResponse(PANEL.read_text())


# ---------------------------------------------------------------- MCP (Model Context Protocol) at /mcp

from mcp.server.transport_security import TransportSecuritySettings  # noqa: E402
from starlette.routing import Route  # noqa: E402
from starlette.types import Receive, Scope, Send  # noqa: E402

from mcp_server import build_server  # noqa: E402

from mcp_server import control_runner  # noqa: E402
from mcp_server import console_runner  # noqa: E402
from mcp_server import CALLER as _MCP_CALLER, feed_recorder, session_note_runner  # noqa: E402
from mcp_server import PIPELINE_STATUS_PATH, pipeline_status_route  # noqa: E402
_mcp = build_server(lambda op, **a: engine(op, "mcp", **a), terminal=lambda since: [l for l in _state["terminal"] if l["at"] > since],
                    control=control_runner(ROOT), console=console_runner(ROOT), notes=session_note_runner(), on_call=feed_recorder())
# Stateless JSON responses: works behind Traefik/Coolify and across container restarts. Host checks are off because
# the endpoint is reached through a proxy under the console's own domain; the bearer token is the gate.
_mcp_http = _mcp.streamable_http_app(streamable_http_path="/mcp", stateless_http=True, json_response=True,
                                     transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))


class _McpEndpoint:
    """/mcp — same Bearer AXF_TOKEN as the API's write routes. A class (not a function) so Starlette passes every
    HTTP method through as raw ASGI."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        tok = current_token()
        if scope["type"] == "http" and tok:
            sent = dict(scope.get("headers") or []).get(b"authorization", b"").decode()
            if sent != f"Bearer {tok}":
                await JSONResponse({"error": "unauthorized — send Authorization: Bearer <AXF_TOKEN>"}, status_code=401, headers={"www-authenticate": "Bearer"})(scope, receive, send)
                return
        # who is calling: each tool call goes into that session's mirror feed (Terminal → sessions nav)
        h = dict(scope.get("headers") or []) if scope["type"] == "http" else {}
        who = (h.get(b"x-axhub-session") or h.get(b"x-axf-session") or b"").decode(errors="replace")[:80]
        _MCP_CALLER.set(who or ("axHub" if b"axhub" in h.get(b"user-agent", b"").lower() else "MCP client"))
        await _mcp_http(scope, receive, send)


app.router.routes.insert(0, Route("/mcp", endpoint=_McpEndpoint()))
if not current_token():
    log("mcp", "AXF_TOKEN is not set — /mcp and the write routes are open; set it before exposing this server", "warn")


# The REST twin of the pipeline_status MCP tool (mcp_server.pipeline_status_route): a small summary and a capped page of
# build rows read from the builds store, never a status file. The gate is `auth`, the same as the build routes (the
# console token, or an admin signed in at the hub), so the route's own bearer check is left off.
_pipeline_status_rest = pipeline_status_route().endpoint


@app.get(PIPELINE_STATUS_PATH, dependencies=[Depends(auth)])
async def pipeline_status_rest(request: Request) -> Any:
    """GET /api/pipeline-status?status=&project=&limit=&offset= → pipeline-status-summary@1 (400 on a bad limit or
    offset, 503 when the builds store can't be read)."""
    return await _pipeline_status_rest(request)


@app.get("/api/mcp")
def mcp_info(request: Request) -> dict[str, Any]:
    """How to connect Claude to this console's MCP endpoint."""
    # Behind Traefik/Coolify the container only sees plain http; the proxy's X-Forwarded-* headers carry what the
    # client actually used, so the advertised URL is https://console.amberxai.com/mcp rather than http://.
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost").split(",")[0].strip()
    base = f"{proto if proto in ('http', 'https') else request.url.scheme}://{host}"
    url = f"{base}/mcp"
    tools = [t.name for t in _mcp._tool_manager.list_tools()]  # noqa: SLF001
    return {"url": url, "auth": "Bearer AXF_TOKEN" if current_token() else "none (AXF_TOKEN not set)", "tools": tools,
            "claudeCode": f'claude mcp add --transport http axf {url} --header "Authorization: Bearer $AXF_TOKEN"',
            "local": "python3 apps/console-web/server/mcp_server.py   (stdio, from a local clone; registered in .mcp.json)"}


# ---------------------------------------------------------------- plugins
#
# Console plugins live in apps/console-web/plugins/<folder>/ (see plugins/README.md):
#   plugin.json          plugin@1 manifest (targets must include "axf-console")
#   web/index.tsx        exports `plugin: AxfWebLibrary` (views, nav, actions) — bundled by Vite
#   server/__init__.py   optional; exports `router: fastapi.APIRouter`, mounted at /api/plugins/<folder>/
# Every plugin route requires the console token for EVERY method (not only writes), and answers 404
# while the plugin is disabled. Plugin routes reach the console's MCP server only through control@1's plugins domain
# (the Plugin commands plugin: gated per command, deletes need a confirm token).
# Folders starting with "_" (templates) are ignored.

import importlib.util
import re as _re
import sys as _sys

PLUGINS_DIR = HERE.parent / "plugins"
_PLUGIN_FOLDER = _re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
_PLUGIN_ID = _re.compile(r"^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$")
PLUGINS: dict[str, dict[str, Any]] = {}


_ws_tickets: dict[str, tuple[float, str]] = {}
_ws_lock = __import__("threading").Lock()


def auth_always(request: HTTPConnection) -> None:
    """Console token for every method. Plugin data (services, logs, settings) is private even to read.
    WebSockets can't send an Authorization header, so they present a one-time ticket from POST /api/ws-ticket
    (single use, 30 s, bound to the path it was issued for); the token itself never goes in a URL."""
    tok = current_token()
    if request.scope.get("type") == "websocket":
        c = wall.wall_caller(request.headers)
        if c and not c.admin:
            raise WebSocketException(code=4403, reason="admins only")
        if not tok:
            if wall.trusted():
                raise WebSocketException(code=4401, reason="console token required")
            return
        t = request.query_params.get("ticket", "")
        with _ws_lock:
            v = _ws_tickets.pop(t, None) if t else None
        if not v or v[0] < time.time() or not request.url.path.startswith(v[1]):
            raise WebSocketException(code=4401, reason="ticket required (POST /api/ws-ticket)")
        return
    if not tok or _token_ok(request, tok):
        request.state.axf_user = _token_caller(request)
        return
    if _wall_admin(request):
        return
    raise HTTPException(401, "console token required (Authorization: Bearer AXF_TOKEN)")


def _plugin_auth(wall_users: bool, folder: str = ""):
    """Plugin routes: the console token or a wall admin, plus wall *users* for plugins that opt in ("wallUsers": true)
    or that an admin granted them (hub permission console.plugin.<folder>). The plugin then limits what a user may do
    from request.state.axf_user."""
    def dep(request: HTTPConnection) -> None:
        if request.scope.get("type") == "http":
            c = wall.wall_caller(request.headers)
            if c and not c.admin and wall.plugin_granted(c, folder, frozenset({folder}) if wall_users else frozenset(), USER_GRANTABLE_PLUGINS):
                if not wall.same_origin(request):
                    raise HTTPException(403, "cross-site request refused")
                request.state.axf_user = c
                return
        auth_always(request)
    return dep


@app.post("/api/ws-ticket", dependencies=[Depends(auth_always)])
def ws_ticket(body: dict[str, Any]) -> dict[str, Any]:
    """A one-time ticket for a plugin WebSocket (``{"path": "/api/plugins/<folder>/…"}``), valid 30 s."""
    path = str(body.get("path") or "")
    if not _re.match(r"^/api/plugins/[a-z0-9-]+/[A-Za-z0-9/_.-]*$", path) or ".." in path:
        raise HTTPException(400, "path must be a plugin route (/api/plugins/<folder>/…)")
    now = time.time()
    t = secrets.token_urlsafe(24)
    with _ws_lock:
        for k in [k for k, v in _ws_tickets.items() if v[0] < now]:
            _ws_tickets.pop(k, None)
        if len(_ws_tickets) > 500:
            raise HTTPException(429, "too many open tickets")
        _ws_tickets[t] = (now + 30, path)
    return {"ticket": t, "expiresIn": 30}


def plugin_enabled(folder: str) -> bool:
    info = PLUGINS.get(folder)
    if not info or info.get("removed"):
        return False
    return bool(_state.get("plugins", {}).get(folder, info.get("enabledByDefault", True)))


def _plugin_guard(folder: str):
    def guard() -> None:
        if not plugin_enabled(folder):
            raise HTTPException(404, f"plugin {folder} is disabled")
    return guard


def _read_plugin_manifest(folder: Path) -> dict[str, Any]:
    raw = json.loads((folder / "plugin.json").read_text())
    if not isinstance(raw, dict) or raw.get("$axf") != "plugin@1":
        raise ValueError('plugin.json must be a plugin@1 manifest ("$axf": "plugin@1")')
    for key in ("id", "name", "version", "kind", "apiLevel"):
        if key not in raw:
            raise ValueError(f"plugin.json is missing {key!r}")
    if not isinstance(raw["id"], str) or not _PLUGIN_ID.match(raw["id"]):
        raise ValueError("plugin id must be namespaced, e.g. ai.amberx.axf.console.hub")
    if "axf-console" not in (raw.get("targets") or []):
        raise ValueError('plugin.json targets must include "axf-console"')
    _plugin_tab(raw)  # a wrong "tabable" is the plugin's own problem, reported like any other
    _plugin_banners(raw)
    # build-defaults@1 (Oct 23 2026): fill the build engine's defaults (e.g. where its UI opens) and refuse what a rule
    # requires (the model that built it)
    d = build_defaults.apply_defaults("plugin", raw)
    if d["problems"]:
        raise ValueError("; ".join(p["message"] for p in d["problems"]))
    return d["value"]


_BANNER_ID = _re.compile(r"[a-z0-9][a-z0-9._-]{0,63}\Z")


def _plugin_banners(m: dict[str, Any]) -> list[str]:
    """plugin@1 `banner` (Oct 23 2026; = framework/cli/plugins.mjs checkBanner): the ids of the banners the plugin
    includes ([] = none; a manifest without the field counts as none). Raises ValueError on a wrong declaration."""
    b = m.get("banner", False)
    if b is False:
        return []
    if not isinstance(b, list) or not b or len(set(map(str, b))) != len(b) or not all(isinstance(x, str) and _BANNER_ID.match(x) for x in b):
        raise ValueError('"banner" is false or a list of banner ids')
    return list(b)


_VIEW_ID = _re.compile(r"[a-z0-9][a-z0-9._-]{0,63}\Z")
_ICON_ID = _re.compile(r"[a-z0-9][a-z0-9-]{0,39}\Z")


def _plugin_tab(m: dict[str, Any]) -> dict[str, str] | None:
    """plugin@1 `tabable` (Oct 22 2026; = framework/cli/plugins.mjs checkTabable): the tab a host app may add for this
    plugin ({view, label, icon?}), None when it isn't tabable. Raises ValueError on a wrong declaration."""
    t = m.get("tabable", False)
    views = [p[5:] for p in (m.get("provides") or []) if isinstance(p, str) and p.startswith("view:")]
    if t is False:
        return None
    if t is True:
        if not views:
            raise ValueError('"tabable": true needs a page (a "view:<id>" in provides)')
        return {"view": views[0], "label": str(m.get("name", ""))}
    if not isinstance(t, dict) or set(t) - {"view", "label", "icon"}:
        raise ValueError('"tabable" is false, true or {view, label?, icon?}')
    view = t.get("view")
    if not isinstance(view, str) or not _VIEW_ID.match(view) or view not in views:
        raise ValueError('"tabable".view must be a page the plugin provides ("view:<id>")')
    label = t.get("label", m.get("name", ""))
    if not isinstance(label, str) or not label.strip() or len(label) > 80:
        raise ValueError('"tabable".label is short text')
    out = {"view": view, "label": label.strip()}
    if "icon" in t:
        if not isinstance(t["icon"], str) or not _ICON_ID.match(t["icon"]):
            raise ValueError('"tabable".icon is an icon name')
        out["icon"] = t["icon"]
    return out


def load_plugins() -> None:
    """Discover plugins and mount their server routers. A broken plugin is reported, never fatal."""
    if not PLUGINS_DIR.is_dir():
        return
    # Parent package for plugin server parts, so a plugin can split its server into modules (`from . import x`).
    if "axf_console_plugins" not in _sys.modules:
        import types as _types
        pkg = _types.ModuleType("axf_console_plugins")
        pkg.__path__ = []  # type: ignore[attr-defined]
        _sys.modules["axf_console_plugins"] = pkg
    loaded_manifests: dict[str, dict[str, Any]] = {}
    for folder in sorted(PLUGINS_DIR.iterdir()):
        if not folder.is_dir() or folder.name.startswith(("_", ".")) or not (folder / "plugin.json").exists():
            continue
        info: dict[str, Any] = {"folder": folder.name, "server": "none", "error": None}
        PLUGINS[folder.name] = info
        try:
            if not _PLUGIN_FOLDER.match(folder.name):
                raise ValueError("plugin folder names are lowercase letters, digits and dashes")
            m = _read_plugin_manifest(folder)
            # One instance per plugin (Brett, Oct 23 2026): a second build of a plugin that is already loaded (same id,
            # or the same plugin built by another model) never loads next to it.
            clash = build_defaults.instance_clash(folder.name, m, loaded_manifests)
            if clash:
                raise ValueError(clash)
            loaded_manifests[folder.name] = m
            bw = m.get("builtWith") if isinstance(m.get("builtWith"), dict) else {}
            info.update({
                "id": m["id"], "name": m["name"], "version": m["version"], "description": m.get("description", ""),
                "author": m.get("author", ""), "provides": m.get("provides", []), "scopes": m.get("scopes", []),
                "enabledByDefault": m.get("enabledByDefault", True) is not False,
                "wallUsers": m.get("wallUsers") is True, "userGrantable": m.get("userGrantable") is True,
                "tabable": _plugin_tab(m), "banner": _plugin_banners(m),
                "builtWith": {k: bw[k] for k in ("model", "builtAt", "rebuildOf", "replacedBy") if isinstance(bw.get(k), str)},
                "opens": m.get("opens", False), "opensUi": m.get("opensUi") if isinstance(m.get("opensUi"), str) else None,
            })
            entry = folder / "server" / "__init__.py"
            if entry.exists():
                name = f"axf_console_plugins.{folder.name.replace('-', '_')}"
                spec = importlib.util.spec_from_file_location(name, entry, submodule_search_locations=[str(entry.parent)])
                if not spec or not spec.loader:
                    raise ImportError("cannot load server/__init__.py")
                module = importlib.util.module_from_spec(spec)
                _sys.modules[name] = module
                spec.loader.exec_module(module)
                router = getattr(module, "router", None)
                if router is None:
                    raise ImportError("server/__init__.py must export `router` (fastapi.APIRouter)")
                app.include_router(router, prefix=f"/api/plugins/{folder.name}",
                                   dependencies=[Depends(_plugin_auth(m.get("wallUsers") is True, folder.name)), Depends(_plugin_guard(folder.name))])
                # A plugin that owns a paired device (manifest "deviceRoutes": true) may export `device_router`: mounted
                # at /api/plugins/<folder>/device/ without the console token (the device has none). Only the enabled
                # check applies; every route there authenticates its caller itself (Phone Connect: the device token).
                device_router = getattr(module, "device_router", None)
                if device_router is not None and m.get("deviceRoutes") is True:
                    app.include_router(device_router, prefix=f"/api/plugins/{folder.name}/device", dependencies=[Depends(_plugin_guard(folder.name))])
                    DEVICE_ROUTE_PREFIXES.add(f"/api/plugins/{folder.name}/device/")
                info["server"] = "loaded"
            log("plugins", f"{info.get('name', folder.name)} {info.get('version', '')} loaded ({info['server']} server)")
        except Exception as e:  # noqa: BLE001 — one bad plugin must not stop the console
            info["error"] = f"{type(e).__name__}: {str(e)[:300]}"
            info["server"] = "error" if (folder / "server").exists() else info["server"]
            log("plugins", f"{folder.name}: {info['error']}", "error")


def _prune_plugin_state() -> None:
    """A plugin whose folder is gone leaves no enabled flag behind (plugin-lifecycle@1)."""
    known = _state.get("plugins", {})
    gone = [f for f in known if f not in PLUGINS]
    for f in gone:
        known.pop(f, None)
    if gone:
        _save_state()


@app.get("/api/plugins")
def list_plugins(request: Request) -> dict[str, Any]:
    # A signed-in hub user sees a plugin as on only when it's on and granted to them (or open to every user).
    c = wall.wall_caller(request.headers)
    def on(f: str) -> bool:
        if not plugin_enabled(f):
            return False
        return not c or wall.plugin_granted(c, f, WALL_USER_PLUGINS, USER_GRANTABLE_PLUGINS)
    return {"items": [{**info, "enabled": on(f)} for f, info in PLUGINS.items()]}


@app.post("/api/plugins/{folder}/enabled", dependencies=[Depends(auth)])
def set_plugin_enabled(folder: str, body: dict[str, Any]) -> dict[str, Any]:
    if folder not in PLUGINS:
        raise HTTPException(404, f"no plugin {folder}")
    on = bool(body.get("enabled"))
    _state.setdefault("plugins", {})[folder] = on
    _save_state()
    log("plugins", f"{PLUGINS[folder].get('name', folder)} {'enabled' if on else 'disabled'}")
    return {"ok": True, "folder": folder, "enabled": on}


import build_defaults  # noqa: E402 — build-defaults@1 + one instance per plugin (framework/schemas/build-defaults.json)

build_defaults.RULES_FILE = ROOT / "framework" / "schemas" / "build-defaults.json"
import plugin_services  # noqa: E402 — generic cross-plugin services (capability names, never plugin folders)

plugin_services.configure(plugin_enabled)
import host_services  # noqa: E402 — the host services client (HOST-SERVICES.md), offered as axf.host-services@1

host_services.register()

# Core context + credentials for plugins (the systems-check plugin, alerts and every feature read the same env).
import console_context  # noqa: E402
import credentials  # noqa: E402

credentials.init(ROOT)
console_context.set_context(ROOT=ROOT, GITHUB_REPO=GITHUB_REPO, PLUGINS=PLUGINS, current_token=current_token, persist_root=_persist_root,
                            data_path=PROFILES.data_path, build_profile=PROFILES.active,
                            project=PROJECTS.active, project_dir=PROJECTS.dir, project_of_profile=PROJECTS.of_profile, project_of_build=PROJECTS.of_build,
                            asgi_app=app, mcp_server=_mcp,
                            log=log, plugin_enabled=plugin_enabled, set_plugin_enabled=lambda f, on: set_plugin_enabled(f, {"enabled": on}), terminal_lines=lambda: list(_state.get("terminal", [])))

load_plugins()
_prune_plugin_state()

# Contract paths a capability serves (the provider plugin's router mounted a second time, same auth; 404 while no
# enabled plugin provides it). control@1 = framework/spec/CONTROL.md's /api/control routes (the Token control plugin);
# console-commands@1 = /api/console (open screens, dialogs, settings, run actions in the open console).
CAPABILITY_MOUNTS = {"control@1": "/api/control"}
CAPABILITY_MOUNTS["console-commands@1"] = "/api/console"  # the Console commands plugin  axf-plugin:console-commands


def _capability_guard(name: str):
    def guard() -> None:
        if plugin_services.get(name) is None:
            raise HTTPException(404, f"no enabled plugin provides {name}")
    return guard


for _cap, _prefix in CAPABILITY_MOUNTS.items():
    _svc = plugin_services.get(_cap)
    if _svc is not None and getattr(_svc, "router", None) is not None:
        app.include_router(_svc.router, prefix=_prefix, dependencies=[Depends(auth), Depends(_capability_guard(_cap))])
        log("plugins", f"{_cap} served at {_prefix}")
WALL_USER_PLUGINS = frozenset(f for f, i in PLUGINS.items() if i.get("wallUsers") is True)
USER_GRANTABLE_PLUGINS = frozenset(f for f, i in PLUGINS.items() if i.get("userGrantable") is True)


# ---- App catalog (app-catalog@1, app_catalog.py): every framework app's APK, filed on axHub for its Apps page ----------
# CI's app-apks bundle -> /projects/_shared/_data/app-catalog (checked against sha256). Checks every 10 min
# (AXF_APP_CATALOG_EVERY seconds); console token on every route.
import app_catalog  # noqa: E402

APP_CATALOG = app_catalog.AppCatalog(GITHUB_REPO, lambda: os.environ.get("GITHUB_TOKEN", ""), app_catalog.default_dir())


@app.get("/api/app-catalog", dependencies=[Depends(auth_always)])
def app_catalog_status() -> dict[str, Any]:
    return {**APP_CATALOG.status(), "catalog": APP_CATALOG.read()}


@app.post("/api/app-catalog/sync", dependencies=[Depends(auth)])
def app_catalog_sync(body: dict[str, Any] | None = None) -> dict[str, Any]:
    try:
        r = APP_CATALOG.sync(force=bool((body or {}).get("force")))
        if r.get("state") == "updated":
            log("build", f"app catalog updated: {', '.join(r.get('added', [])) or 'nothing new'}")
        return r
    except app_catalog.CatalogError as e:
        raise HTTPException(409, str(e)) from None


# ---- Plugin catalog (plugin-catalog@1, framework/cli/plugin-catalog.mjs): plugins kept on axHub ----------------------
# /projects/_shared/_data/plugin-catalog (the console mounts /projects). Console token on every route (admins only behind
# the wall); never on MCP. Installing a console plugin unpacks it into this clone, runs its lifecycle install and commits
# it to the repo on GitHub, so the 5-minute update rebuilds the console with it. Other apps read packages here with
# the console token and install them on their side.
CATALOG_CLI = ROOT / "framework" / "cli" / "plugin-catalog.mjs"
import threading as _threading  # noqa: E402
_catalog_lock = _threading.Lock()
_CATALOG_KIND = _re.compile(r"^[a-z][a-z0-9-]{0,31}$")
_CATALOG_VERSION = _re.compile(r"^[0-9][0-9A-Za-z.+-]{0,60}$")
MAX_PACKAGE_BODY = 12 * 1024 * 1024


def _catalog(args: list[str], stdin: str | None = None, timeout: int = 300) -> dict[str, Any]:
    proc = subprocess.run(["node", str(CATALOG_CLI), *args, "--json"], cwd=ROOT, input=stdin, capture_output=True, text=True, timeout=timeout,
                          env={**os.environ, "AXF_ROOT": str(ROOT), "AXF_STATE": str(STATE)})
    try:
        out = json.loads((proc.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise HTTPException(500, f"plugin-catalog failed: {(proc.stderr or proc.stdout)[-400:]}") from None
    if out.get("ok") is False:
        msg = str(out.get("error", "plugin-catalog failed"))
        raise HTTPException(404 if "not in the catalog" in msg or "has no version" in msg else 503 if "not reachable" in msg else 400, msg)
    return out


def _local_plugin(folder: str) -> dict[str, Any] | None:
    f = ROOT / "apps" / "console-web" / "plugins" / folder / "plugin.json"
    try:
        if f.parent.is_symlink():
            return None
        m = json.loads(f.read_text())
        bw = m.get("builtWith") if isinstance(m.get("builtWith"), dict) else {}
        return {"id": m.get("id"), "version": m.get("version"), "model": bw.get("model"), "builtAt": bw.get("builtAt")}
    except (OSError, ValueError):
        return None


def _catalog_args(kind: str, folder: str) -> None:
    if not _CATALOG_KIND.match(kind or "") or not _PLUGIN_FOLDER.match(folder or ""):
        raise HTTPException(400, "bad plugin kind or folder")


@app.get("/api/plugin-catalog", dependencies=[Depends(auth_always)])
def catalog_list(kind: str = "") -> dict[str, Any]:
    if kind and not _CATALOG_KIND.match(kind):
        raise HTTPException(400, "bad plugin kind")
    out = _catalog(["list"] + (["--kind", kind] if kind else []))
    out.pop("root", None)
    for it in out.get("items", []):
        if it.get("kind") == "console":
            local = _local_plugin(str(it.get("folder", "")))
            it["installed"] = local["version"] if local and local.get("id") == it.get("id") else None
            it["installedModel"] = local.get("model") if local and local.get("id") == it.get("id") else None
            it["clash"] = bool(local and local.get("id") != it.get("id"))
            it["loaded"] = it.get("folder") in PLUGINS and not PLUGINS[it["folder"]].get("removed")
    return out


@app.get("/api/plugin-catalog/package", dependencies=[Depends(auth_always)])
def catalog_package(kind: str, folder: str, version: str = "") -> Any:
    """A verified plugin-package@1 (files in base64). Other apps fetch their plugins here, server to server."""
    _catalog_args(kind, folder)
    if version and not _CATALOG_VERSION.match(version):
        raise HTTPException(400, "bad version")
    args = ["package", kind, folder] + (["--version", version] if version else [])
    return _catalog(args)


@app.post("/api/plugin-catalog/install", dependencies=[Depends(auth_always)])
def catalog_install(body: dict[str, Any]) -> dict[str, Any]:
    """Install (or update) a console plugin from the catalog into this clone and commit it to GitHub."""
    folder = str(body.get("folder", ""))
    _catalog_args("console", folder)
    version = str(body.get("version", "") or "")
    if version and not _CATALOG_VERSION.match(version):
        raise HTTPException(400, "bad version")
    if body.get("confirm") != folder:
        raise HTTPException(400, f'installing runs the plugin\'s code on this server: confirm with the folder name ("{folder}")')
    if not _catalog_lock.acquire(blocking=False):
        raise HTTPException(409, "another catalog install is running")
    if not _lifecycle_lock.acquire(blocking=False):
        _catalog_lock.release()
        raise HTTPException(409, "a plugin install/uninstall is running")
    try:
        args = ["install", "console", folder, "--no-state"]
        if body.get("update"):
            args.append("--update")
        publish = body.get("publish", True) is not False and bool(os.environ.get("GITHUB_TOKEN"))
        if publish:
            args.append("--publish")
        if version:
            args += ["--version", version]
        out = _catalog(args, timeout=600)
        _state.setdefault("plugins", {})[folder] = True
        _save_state()
        log("plugins", f"{folder} {'updated' if out.get('updated') else 'installed'} from the plugin catalog ({out.get('version')})")
        out["restartNeeded"] = True
        out["note"] = ("Committed to GitHub: the console rebuilds with it within about 5 minutes." if (out.get("published") or {}).get("pushed")
                       else "Already on GitHub: the console loads it at its next rebuild." if publish
                       else "Unpacked in this clone only (no GITHUB_TOKEN): it loads after the next rebuild of this console, but other clones won't get it.")
        return out
    finally:
        _lifecycle_lock.release()
        _catalog_lock.release()


@app.post("/api/plugin-catalog/swap", dependencies=[Depends(auth_always)])
def catalog_swap(body: dict[str, Any]) -> dict[str, Any]:
    """Replace an installed console plugin with another build of it from the catalog (e.g. its Fable rebuild): Plugin
    Update's confirmed swap. Removes the old build (its hook, and its data unless keepData; backed up) and installs the
    new one in the same folder, so there is never a second copy (one instance per plugin, Brett, Oct 23 2026).
    Needs {"folder", "confirm": "replace <folder>"}."""
    folder = str(body.get("folder", ""))
    _catalog_args("console", folder)
    version = str(body.get("version", "") or "")
    if version and not _CATALOG_VERSION.match(version):
        raise HTTPException(400, "bad version")
    if body.get("confirm") != f"replace {folder}":
        raise HTTPException(400, f'replacing removes the installed build and runs the new one\'s code on this server: confirm with "replace {folder}"')
    if not _catalog_lock.acquire(blocking=False):
        raise HTTPException(409, "another catalog install is running")
    if not _lifecycle_lock.acquire(blocking=False):
        _catalog_lock.release()
        raise HTTPException(409, "a plugin install/uninstall is running")
    try:
        args = ["swap", folder, "--no-state"]
        if body.get("keepData"):
            args.append("--keep-data")
        publish = body.get("publish", True) is not False and bool(os.environ.get("GITHUB_TOKEN"))
        if publish:
            args.append("--publish")
        if version:
            args += ["--version", version]
        out = _catalog(args, timeout=600)
        _state.setdefault("plugins", {})[folder] = True
        _save_state()
        f, t = out.get("from") or {}, out.get("to") or {}
        log("plugins", f"{folder} replaced: {f.get('version')} ({f.get('model')}) → {t.get('version')} ({t.get('model')}) from the plugin catalog")
        out["restartNeeded"] = True
        return out
    finally:
        _lifecycle_lock.release()
        _catalog_lock.release()


@app.post("/api/plugin-catalog/publish", dependencies=[Depends(auth_always)])
async def catalog_publish(request: Request) -> dict[str, Any]:
    """Put a plugin in the catalog: {"folder"} = a console plugin in this clone, or {"package": plugin-package@1} from elsewhere."""
    raw = await request.body()
    if len(raw) > MAX_PACKAGE_BODY:
        raise HTTPException(413, "package too large")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "body is not JSON") from None
    who = str(getattr(request.state, "axf_user", {}).get("name", "") if isinstance(getattr(request.state, "axf_user", None), dict) else "")
    src = f"console{(' · ' + who) if who else ''} · {str(body.get('from', ''))[:60]}".rstrip(" ·")
    def run() -> dict[str, Any]:
        with _catalog_lock:
            if isinstance(body.get("package"), dict):
                return _catalog(["publish-package", "-", "--from", src], stdin=json.dumps(body["package"]))
            folder = str(body.get("folder", ""))
            _catalog_args("console", folder)
            d = ROOT / "apps" / "console-web" / "plugins" / folder
            if d.is_symlink() or not d.is_dir():
                raise HTTPException(404, f"{folder} is not a console plugin in this clone")
            return _catalog(["publish", str(d), "--kind", "console", "--from", src])
    out = await run_in_threadpool(run)
    item = out.get("item") or {}
    log("plugins", f"{item.get('kind')}/{item.get('folder')} {item.get('version')} {'published to' if out.get('published') else 'already in'} the plugin catalog")
    return out


@app.post("/api/plugin-catalog/remove", dependencies=[Depends(auth_always)])
def catalog_remove(body: dict[str, Any]) -> dict[str, Any]:
    kind, folder = str(body.get("kind", "")), str(body.get("folder", ""))
    _catalog_args(kind, folder)
    if body.get("confirm") != folder:
        raise HTTPException(400, f'confirm with the folder name ("{folder}")')
    with _catalog_lock:
        out = _catalog(["remove", kind, folder])
    log("plugins", f"{kind}/{folder} taken out of the plugin catalog")
    return out


# ---- App plugins (plugin-catalog kinds with `into`; none since apps/axhub-web folded into the console, Nov 20 2026): the console holds the
# repo, so it installs another app's web plugins for it and commits just that folder; the app's own 5-minute update
# rebuilds with it. Console token; never on MCP.
_APP_PLUGIN_KINDS: set[str] = set()  # axhub retired Nov 20 2026 (its web app folded into the console), amberx before it
# What happens once the change is on GitHub, per kind (default: the app's own 5-minute update rebuilds it).
_APP_PLUGIN_AFTER: dict[str, tuple[str, str]] = {}


def _app_kind(kind: str) -> None:
    if kind not in _APP_PLUGIN_KINDS:
        raise HTTPException(404, f"no app takes {kind!r} plugins here")


@app.get("/api/app-plugins/{kind}", dependencies=[Depends(auth_always)])
def app_plugins_list(kind: str) -> dict[str, Any]:
    _app_kind(kind)
    return _catalog(["app-list", kind])


def _app_plugin_change(kind: str, body: dict[str, Any], install: bool) -> dict[str, Any]:
    _app_kind(kind)
    folder = str(body.get("folder", ""))
    _catalog_args(kind, folder)
    version = str(body.get("version", "") or "")
    if version and not _CATALOG_VERSION.match(version):
        raise HTTPException(400, "bad version")
    if body.get("confirm") != folder:
        raise HTTPException(400, f'confirm with the folder name ("{folder}")')
    if not _catalog_lock.acquire(blocking=False):
        raise HTTPException(409, "another catalog install is running")
    try:
        args = (["app-install", kind, folder] + (["--update"] if body.get("update") else []) + (["--version", version] if version else [])) if install else ["app-uninstall", kind, folder]
        publish = body.get("publish", True) is not False and bool(os.environ.get("GITHUB_TOKEN"))
        if publish:
            args.append("--publish")
        out = _catalog(args, timeout=600)
        log("plugins", f"{kind}/{folder} {'installed' if install else 'removed'} for its app ({out.get('dir')})")
        pushed = bool((out.get("published") or {}).get("pushed"))
        after = _APP_PLUGIN_AFTER.get(kind, ("the app rebuilds with it within about 5 minutes.", "the app rebuilds without it within about 5 minutes."))
        out["note"] = ((f"Committed to GitHub: {after[0]}" if install else f"Removed on GitHub: {after[1]}") if pushed
                       else "GitHub already had it that way." if publish
                       else "Changed in this clone only (no GITHUB_TOKEN): the app on the server won't change until it reaches GitHub.")
        return out
    finally:
        _catalog_lock.release()


@app.post("/api/app-plugins/{kind}/install", dependencies=[Depends(auth_always)])
def app_plugins_install(kind: str, body: dict[str, Any]) -> dict[str, Any]:
    return _app_plugin_change(kind, body, True)


@app.post("/api/app-plugins/{kind}/uninstall", dependencies=[Depends(auth_always)])
def app_plugins_uninstall(kind: str, body: dict[str, Any]) -> dict[str, Any]:
    return _app_plugin_change(kind, body, False)


@app.get("/api/plugin-services", dependencies=[Depends(auth_always)])
def list_plugin_services() -> dict[str, Any]:
    return {"items": plugin_services.available()}


# ---------------------------------------------------------------- plugin lifecycle (framework/cli/plugin-lifecycle.mjs)
#
# Generic install / uninstall / stale-check for every plugin (plugin-lifecycle@1). These routes are the console's,
# not a plugin's, so they keep working while a plugin is disabled or after its code is gone. One action at a time.

import threading as _threading  # noqa: E402

LIFECYCLE = ROOT / "framework" / "cli" / "plugin-lifecycle.mjs"
_lifecycle_lock = _threading.Lock()


def _lifecycle(args: list[str], timeout: int = 300) -> dict[str, Any]:
    proc = subprocess.run(["node", str(LIFECYCLE), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout,
                          env={**os.environ, "AXF_ROOT": str(ROOT), "AXF_STATE": str(STATE)})
    try:
        out = json.loads((proc.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise HTTPException(500, f"plugin-lifecycle failed: {(proc.stderr or proc.stdout)[-400:]}") from None
    if not out.get("ok"):
        raise HTTPException(400, out.get("error", "plugin-lifecycle failed"))
    return out


@app.get("/api/plugin-lifecycle", dependencies=[Depends(auth_always)])
def lifecycle_list() -> dict[str, Any]:
    return _lifecycle(["list"])


@app.get("/api/plugin-lifecycle/{folder}", dependencies=[Depends(auth_always)])
def lifecycle_status(folder: str) -> dict[str, Any]:
    if not _PLUGIN_FOLDER.match(folder):
        raise HTTPException(400, "bad plugin folder")
    out = _lifecycle(["status", folder])
    out["loaded"] = folder in PLUGINS and not PLUGINS[folder].get("removed")
    out["enabled"] = plugin_enabled(folder)
    return out


@app.post("/api/plugin-lifecycle/{folder}/{action}", dependencies=[Depends(auth)])
def lifecycle_action(folder: str, action: str, body: dict[str, Any]) -> dict[str, Any]:
    if not _PLUGIN_FOLDER.match(folder):
        raise HTTPException(400, "bad plugin folder")
    if not _lifecycle_lock.acquire(blocking=False):
        raise HTTPException(409, "another plugin install/uninstall is running")
    try:
        if action == "install":
            out = _lifecycle(["install", folder, "--no-state"])
            _state.setdefault("plugins", {})[folder] = True
            _save_state()
            log("plugins", f"{folder} installed (data folder + hooks)")
            return out
        if action == "check":
            return _lifecycle(["check", folder] + (["--after-uninstall"] if body.get("afterUninstall") else []))
        if action == "restore":
            return _lifecycle(["restore", folder, str(body.get("backup", ""))])
        if action != "uninstall":
            raise HTTPException(404, f"unknown lifecycle action {action}")
        dry = bool(body.get("dryRun"))
        if not dry and body.get("confirm") != folder:
            raise HTTPException(400, f'type the plugin folder name ("{folder}") to confirm')
        args = ["uninstall", folder, "--no-state"]
        for flag in ("data", "code", "all", "publish"):
            if body.get(flag):
                args.append(f"--{flag}")
        if body.get("backup") is False:
            args.append("--no-backup")
        if dry:
            args.append("--dry-run")
        out = _lifecycle(args, timeout=600)
        if not dry:
            if not out.get("code"):
                # data only: the code stays, so keep it OFF (it would otherwise come back enabled by default and recreate its data)
                _state.setdefault("plugins", {})[folder] = False
                _save_state()
            if out.get("code"):
                plugin_services.withdraw(folder)
                if folder in PLUGINS:
                    PLUGINS[folder]["removed"] = True
                    PLUGINS[folder]["enabledByDefault"] = False  # its routes 404 until the console restarts without it
                _state.get("plugins", {}).pop(folder, None)
                _save_state()
                out["restartNeeded"] = True
            log("plugins", f"{folder} uninstalled ({'code + ' if out.get('code') else ''}{'data' if out.get('data') else 'no data'})")
        return out
    finally:
        _lifecycle_lock.release()

# The systems check lives in a plugin that provides axf.syscheck@1; alerts use it when it's installed.


def _systems_checks() -> list[dict[str, Any]]:
    sc = plugin_services.get("axf.syscheck@1")
    return sc.run_all() if sc else []

# ---------------------------------------------------------------- developer alerts (server/alerts.py)

import alerts as alerts_hub  # noqa: E402


def _pending_file() -> Path:
    return PROFILES.data_path("framework/plan/pending.json")  # the active build profile's list


ALERTS = alerts_hub.AlertHub(STATE.parent, log=log, github_token=_gh_token, default_repos=[GITHUB_REPO],
                             systems=_systems_checks, pending_file=_pending_file, plugins=PLUGINS)
app.include_router(alerts_hub.router_for(ALERTS, auth_always))

# ---- Console control (console-control@1, framework/spec/CONSOLE-CONTROL.md): /api/console-control/* (console_control_api.py)
import console_control_api  # noqa: E402

app.include_router(console_control_api.router_for(auth))

# ---- The hub's own pages (hub-pages@1, server/hub_pages.py): the axHub plugins' relay to the hub's /auth/api/*.
# Only a wall admin's browser may use it (it checks that itself); the console token alone never reaches the hub here.
import hub_pages  # noqa: E402

app.include_router(hub_pages.router_for(STATE.parent))

# ---- Host services (host-service@1, framework/spec/HOST-SERVICES.md): /api/host-services/* (host_services_routes.py)
import host_services_routes  # noqa: E402

app.include_router(host_services_routes.router_for(auth))
app.include_router(__import__("builds_events").router_for(auth))  # builds-events@1 (server/builds_events.py): POST /api/builds/updated, GET /api/builds/events (SSE)
app.include_router(__import__("build_id").router_for(auth))  # build-id@1 (server/build_id.py): POST /api/build-id (the one place a surface asks for a build ID), GET /api/build-id/<id>
app.include_router(__import__("pipeline_status").router_for(auth))  # pipeline-snapshot@1 (server/pipeline_status.py): GET /api/pipeline/status, the whole pipeline in one snapshot made on the VPS
app.include_router(__import__("command_policy_routes").router_for(auth))  # command-policy@1 (server/command_policy.py): POST /api/command-policy/resolve, GET /api/command-policy (each plugin command's effect, tags and policy)


async def _host_error(_request: Request, exc: Exception) -> JSONResponse:
    """host-error@1 answers carry the frame itself as the body (REST, MCP and the UI read the same code)."""
    return JSONResponse(exc.frame(), status_code=exc.status_code)  # type: ignore[attr-defined]


app.add_exception_handler(host_services.HostServiceError, _host_error)
console_context.set_context(raise_alert=lambda inp: ALERTS.raise_alert(inp)[0], resolve_alerts=ALERTS.resolve, alerts_changed=ALERTS.touch)


async def _alert_on_crash(request: Request, exc: Exception) -> JSONResponse:
    """An unhandled API error becomes a crash alert, keyed by the route template (never the raw path, so random URLs
    can't make new alerts) and rate-limited in the hub; the client gets the usual 500. Runs inside Starlette's
    ServerErrorMiddleware, so no route's streaming behaviour changes."""
    from starlette.concurrency import run_in_threadpool

    route = getattr(request.scope.get("route"), "path", None) or "unrouted"
    await run_in_threadpool(ALERTS.crash, f"api {request.method} {route}", exc)
    return JSONResponse({"detail": "Internal Server Error"}, status_code=500)


app.add_exception_handler(Exception, _alert_on_crash)


# ---------------------------------------------------------------- Watch live (watch-live@1)
import previews  # noqa: E402 — headless sessions' live previews, proxied at /preview/<session>/<app>/ (server/previews.py)


def _preview_allowed(conn: HTTPConnection, _session: str, _app: str) -> bool:
    """Same people as the console API: a wall admin, the console token, or anyone on an open console (no token, no wall)."""
    c = wall.wall_caller(conn.headers)
    if c:
        return c.admin
    tok = current_token()
    if not tok:
        return not wall.trusted()
    return _token_ok(conn, tok)


previews.mount(app, ROOT, current_token, _preview_allowed)


# ---------------------------------------------------------------- the console itself

class _HashedAssets(StaticFiles):
    """Vite's /assets files carry a content hash in their name, so they never change: cache them for a year. With one chunk
    per plugin (src/pluginLoader.tsx), a deploy re-downloads only the chunks that changed."""

    async def get_response(self, path, scope):  # type: ignore[override]
        r = await super().get_response(path, scope)
        if r.status_code == 200:
            r.headers["cache-control"] = "public, max-age=31536000, immutable"
        return r


if DIST.exists():
    app.mount("/assets", _HashedAssets(directory=DIST / "assets"), name="assets")
    if (DIST / "data").exists():
        app.mount("/data", StaticFiles(directory=DIST / "data"), name="data")

    _DIST_ROOT = DIST.resolve()

    @app.get("/{path:path}")
    def spa(path: str) -> Response:
        # An API path that no route answered is a 404 in JSON, not the console page: a caller's r.json() then fails with
        # the real cause (a removed or mistyped route) instead of an HTML parse error.
        if _api_path(path):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        # Never serve anything outside dist/: the path arrives decoded, so ../ (also as %2e%2e or %2f) must be refused here.
        try:
            f = (_DIST_ROOT / path).resolve()
            is_file = bool(path) and f.is_relative_to(_DIST_ROOT) and f.is_file()
        except (OSError, ValueError, RuntimeError):  # a path too long, with a NUL byte or a symlink loop is simply not a file
            is_file = False
        if is_file and f.name != "index.html":
            return FileResponse(f)
        # index.html names this build's hashed entry chunk, and a deploy empties dist/assets: it must be revalidated on
        # every load, or a heuristically cached copy asks for a bundle that no longer exists (a blank console).
        return FileResponse(_DIST_ROOT / "index.html", headers={"cache-control": "no-cache"})


def _api_path(path: str) -> bool:
    """True for a path under /api or /mcp (the SPA fallback must not answer those with the console page)."""
    head = path.lstrip("/").split("/", 1)[0]
    return head in ("api", "mcp")
