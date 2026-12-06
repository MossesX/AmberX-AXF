"""API routers, found by discovery.

Every module in this package that defines `build_router(ctx) -> fastapi.APIRouter` is imported and included by
server/main.py at startup, in name order. `ctx` is server.context.Ctx (.store, .config, .require_admin). Modules whose
name starts with an underscore, and modules without `build_router`, are left alone (helpers).
"""
