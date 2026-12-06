"""X Gallery server: the API under /api and the built web app for everything else.

Run: `cd apps/xgallery && uvicorn server.main:app --port ${PORT:-7095}` (or `uvicorn main:app` from inside server/).

Environment: AXF_DATA_URL + AXF_DATA_TOKEN (the data store, see store.py), XGALLERY_SECRET (cookie signing, see
deps.py), XGALLERY_DIST (the built web app; default `../dist`).

Feature routes live in `routes/`: every module there with a module-level `router` is included at startup, so a new
route file needs no change here.
"""
from __future__ import annotations

import importlib
import logging
import os
import pkgutil
import sys
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

HERE = Path(__file__).resolve().parent
# The server is one package (route files import `..store` and `..deps`). Started as a bare `main` from inside the
# folder, it still loads its siblings as that package, so there is one copy of each module either way.
PACKAGE = __package__ or HERE.name
if not __package__ and str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))
deps = importlib.import_module(f"{PACKAGE}.deps")
store = importlib.import_module(f"{PACKAGE}.store")

log = logging.getLogger("xgallery")
NO_CACHE = "no-cache"
IMMUTABLE = "public, max-age=31536000, immutable"
# Web app routes whose last segment is a token with a dot in it (served the app shell, never treated as a file).
CLIENT_TOKEN_ROUTES = ("s/",)


def dist_dir() -> Path:
    return Path(os.environ.get("XGALLERY_DIST") or HERE.parent / "dist").resolve()


def include_routes(app: FastAPI) -> list[str]:
    """Include `router` from every module in routes/ (file-name order; names starting with `_` are skipped).
    A module that fails to import stops the server from starting: a missing feature must never look like a 404."""
    routes = importlib.import_module(f"{PACKAGE}.routes")
    included: list[str] = []
    for info in sorted(pkgutil.iter_modules(routes.__path__), key=lambda m: m.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{routes.__name__}.{info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            app.include_router(router)
            included.append(info.name)
    return included


def create_app() -> FastAPI:
    app = FastAPI(title="X Gallery", docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(store.StoreError)
    async def _store_error(_req: Request, e: store.StoreError):
        # The store's own conflicts and bad keys are the caller's to handle; anything else is "the data store is down".
        if e.code in ("conflict", "invalid_key", "too_large"):
            return JSONResponse({"error": e.code, "message": e.message}, status_code=e.status)
        log.error("data store: %s %s", e.code, e.message)
        return JSONResponse({"error": "data_unavailable", "message": "The gallery's data store is not available"}, status_code=503)

    @app.get("/api/health")
    def health():
        return {"ok": True, "app": "xgallery", "routes": app.state.routes,
                "data": store.configured(), "secret": deps.secret_configured(), "web": (dist_dir() / "index.html").is_file()}

    app.state.routes = include_routes(app)

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_not_found(rest: str):
        raise HTTPException(404, "Not found")

    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str):
        """The built app: a file under dist when the path names one, else index.html (client-side routes)."""
        dist = dist_dir()
        index = dist / "index.html"
        if path:
            f = (dist / path).resolve()
            if f.is_relative_to(dist) and f.is_file():
                hashed = "assets" in f.relative_to(dist).parts[:1]
                return FileResponse(f, headers={"Cache-Control": IMMUTABLE if hashed else NO_CACHE})
            # A missing file is a 404, never the app shell. Client routes whose last segment carries a dot are not files:
            # a private link is `/s/<shareId>.<mac>` and must open the app when someone follows it cold.
            if Path(path).suffix and not path.startswith(CLIENT_TOKEN_ROUTES):
                raise HTTPException(404, "Not found")
        if not index.is_file():
            raise HTTPException(503, "The web app is not built")
        return FileResponse(index, headers={"Cache-Control": NO_CACHE})

    return app


app = create_app()
