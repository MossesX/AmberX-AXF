"""James's landing page: the page his hub opens on, which he edits himself on the page. Mounted at
/api/plugins/hub-landing/ (console token). Split out of the MCP client plugin (Dec 2026).

Its logo, picture and "Latest files" come from James's Files (capability ``axf.hub-files@1``, server/hub_files.py);
with Files off the page still opens and those parts say Files is off.

Brett's admin login (admin / admin, a new password on the first sign-in) and its access log, which only the admin
login reads, are server/admin_auth.py and server/access_log.py, mounted with the page.

James's nightly backups (plain .tar.gz on the VPS, not encrypted), which Brett lists and restores from his console,
are server/backup.py (james/backups), mounted with the page too.

The app config of a hub's pages container (assets/james-app.json, named by AXF_HUB_APP) is server/app_config.py:
the page reads it at device/app and drops the Dev Console's application menu (web/app.ts).

Walled (Dec 20 2026): every route carries ``hub_files.admin_wall``, so a browser signed in only as admin never reaches
James's files, pictures, galleries, storage or backups through this plugin.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from . import app_config  # noqa: F401 - adds device/app (which app this container is) to the device routes
from .backup import router as _backup_router
from .hub_files import admin_wall
from .landing import router as _page_router
from .login_guard import device_router  # noqa: F401 - the hub's sign-in page and the admin wall, no console token (deviceRoutes)

_page_router.include_router(_backup_router)
router = APIRouter(dependencies=[Depends(admin_wall)])
router.include_router(_page_router)
