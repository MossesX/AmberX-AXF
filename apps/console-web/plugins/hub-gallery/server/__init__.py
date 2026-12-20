"""James's photo and video gallery and its share links. Mounted at /api/plugins/hub-gallery/ (console token).
Split out of the MCP client plugin (Dec 2026).

The gallery shows what is in James's Files (capability ``axf.hub-files@1``, server/hub_files.py). The viewer's media
route (signed tickets) and the share-link pages are device routes: each checks its caller itself (a ticket, or the link
and its password). Share links made before the split keep working at their old address (plugin.json
``deviceRouteAliases``).
"""
from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from . import gallery as _gallery, share_links as _share

router = APIRouter()
router.include_router(_gallery.router)
router.include_router(_share.router)

device_router = APIRouter()


@device_router.post("/hello")
async def device_hello() -> JSONResponse:
    """The paired-device hello every plugin with device routes answers. This plugin pairs no device (its device routes
    check a media ticket or a share link themselves), so a device token is refused with a wire error, never the wall's
    bare 401."""
    return JSONResponse({"error": {"code": "denied", "message": "no device pairs with this plugin: media tickets and share links check themselves"}},
                        status_code=403, headers={"cache-control": "no-store", "pragma": "no-cache"})


device_router.include_router(_gallery.device_router)
device_router.include_router(_share.device_router)
