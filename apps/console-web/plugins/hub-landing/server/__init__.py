"""James's landing page: the page his hub opens on, which he edits himself on the page. Mounted at
/api/plugins/hub-landing/ (console token). Split out of the MCP client plugin (Dec 2026).

Its logo, picture and "Latest files" come from James's Files (capability ``axf.hub-files@1``, server/hub_files.py);
with Files off the page still opens and those parts say Files is off.

Brett's admin login (admin / admin, a new password on the first sign-in) and its access log, which only the admin
login reads, are server/admin_auth.py and server/access_log.py, mounted with the page.

James's nightly backups (plain .tar.gz on the VPS, not encrypted), which Brett lists and restores from his console,
are server/backup.py (james/backups), mounted with the page too.
"""
from __future__ import annotations

from .backup import router as _backup_router
from .landing import router

router.include_router(_backup_router)
