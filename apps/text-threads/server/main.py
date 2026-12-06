"""Text Threads server: the admin API, the public share API and the built web app, on one port.

    cd apps/text-threads && uvicorn server.main:app --host 0.0.0.0 --port 8000
    TT_DEV_ADMIN=1 uvicorn server.main:app --reload          # local run, no sign-in wall

Startup (`create_app`):
  1. config = server.config.get_config() (read from the environment), store = server.store.open_store(config)
  2. ctx = Ctx(store, config, require_admin)
  3. every module in server/routers/ with `build_router(ctx) -> APIRouter` is imported and included (name order)
  4. GET /api/health, then the web app from ../web/dist (TT_WEB_DIST overrides) with SPA fallback: a real file is
     served as is, everything else that is not /api gets index.html (so /s/<token> and /threads/<id> open the app)

Siblings (config, store, the routers) are imported inside `create_app`, never at module top, so this module loads on
its own. `app` is built on first use (uvicorn's `server.main:app`); tests call `create_app` with their own parts.

/s/ and /api/share/ responses carry `X-Robots-Tag: noindex, nofollow`: share links are public but never indexed.
"""
from __future__ import annotations

import importlib
import logging
import os
import pkgutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response

log = logging.getLogger("text-threads")

HERE = Path(__file__).resolve().parent
PACKAGE = __package__ or "server"
ROBOTS = "noindex, nofollow"
NOINDEX_PREFIXES = ("/s/", "/api/share/")


def default_dist() -> Path:
    return Path(os.environ["TT_WEB_DIST"]) if os.environ.get("TT_WEB_DIST") else HERE.parent / "web" / "dist"


def noindex(path: str) -> bool:
    return path == "/s" or path.startswith(NOINDEX_PREFIXES)


def load_routers(app: FastAPI, ctx: Any, package: str) -> list[str]:
    """Imports every module of `package` and includes its `build_router(ctx)`. Returns the names it included.
    A module that fails to import or to build stops the start: a missing admin or share API must never go unnoticed."""
    pkg = importlib.import_module(package)
    included: list[str] = []
    for info in sorted(pkgutil.iter_modules(pkg.__path__), key=lambda m: m.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{package}.{info.name}")
        build = getattr(module, "build_router", None)
        if not callable(build):
            continue
        app.include_router(build(ctx))
        included.append(info.name)
    log.info("routers: %s", ", ".join(included) or "none")
    return included


def create_app(config: Any = None, store: Any = None, routers_package: str | None = None,
               dist: Path | str | None = None, require_admin: Any = None) -> FastAPI:
    """Builds the app. Every part can be handed in (tests); what is left out is loaded from its sibling module."""
    from .context import Ctx

    if config is None:
        from .config import get_config
        config = get_config()
    if store is None:
        from .store import open_store
        store = open_store(config)
    if require_admin is None:
        from .auth import require_admin
    ctx = Ctx(store=store, config=config, require_admin=require_admin)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        close = getattr(store, "close", None)
        if callable(close):
            close()

    app = FastAPI(title="Text Threads", version="1.0.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.ctx = ctx

    @app.middleware("http")
    async def robots(request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        if noindex(request.url.path):
            response.headers["X-Robots-Tag"] = ROBOTS
        return response

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"ok": True, "service": "text-threads", "routers": app.state.routers}

    app.state.routers = load_routers(app, ctx, routers_package or f"{PACKAGE}.routers")

    dist_root = Path(dist) if dist is not None else default_dist()

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_unknown(path: str) -> JSONResponse:  # an unknown API path is a 404, never the web app
        return JSONResponse({"detail": "Not Found"}, status_code=404)

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> Response:
        root = dist_root.resolve()  # looked up per request: the web app may be built after the server starts
        index = root / "index.html"
        if path == "api":
            raise HTTPException(status_code=404)
        # Never serve anything outside dist/: the path arrives decoded, so ../ (also as %2e%2e or %2f) is refused here.
        if path and not path.startswith("s/"):
            try:
                f = (root / path).resolve()
                if f.is_relative_to(root) and f.is_file():
                    cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
                    return FileResponse(f, headers={"cache-control": cache})
            except (OSError, ValueError):
                pass
            if path.startswith("assets/"):
                raise HTTPException(status_code=404)  # a missing hashed file is missing, not the app shell
        if not index.is_file():
            raise HTTPException(status_code=503, detail="the web app is not built (apps/text-threads/web/dist)")
        return FileResponse(index, media_type="text/html", headers={"cache-control": "no-cache"})

    return app


_app: FastAPI | None = None


def __getattr__(name: str) -> Any:
    """`server.main:app` for uvicorn, built the first time it is asked for."""
    global _app
    if name == "app":
        if _app is None:
            _app = create_app()
        return _app
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
