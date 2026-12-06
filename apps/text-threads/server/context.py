"""The one object every router gets: `build_router(ctx) -> APIRouter`.

    def build_router(ctx):
        r = APIRouter(prefix="/api/threads", dependencies=[Depends(ctx.require_admin)])
        @r.get("")
        def threads(): return ctx.store.list_threads()
        return r

Public routes (share links) leave the dependency off and check their own token.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable


@dataclass
class Ctx:
    store: Any  # server.store.open_store(config)
    config: Any  # server.config.Config
    require_admin: Callable[..., Any]  # FastAPI dependency: Depends(ctx.require_admin)
