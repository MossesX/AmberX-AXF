"""X Gallery API routes.

Every module in this folder that defines a module-level `router` (a FastAPI `APIRouter`) is included by `main.py` at
startup, in file-name order. A new feature adds one file here and edits nothing else:

    from fastapi import APIRouter, Depends

    from .. import store
    from ..deps import require_owner

    router = APIRouter(prefix="/api/albums", tags=["albums"])

Modules whose name starts with `_` are skipped.
"""
