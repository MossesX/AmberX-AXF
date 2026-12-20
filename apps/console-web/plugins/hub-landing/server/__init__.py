"""James's landing page: the page his hub opens on, which he edits himself on the page. Mounted at
/api/plugins/hub-landing/ (console token). Split out of the MCP client plugin (Dec 2026).

Its logo, picture and "Latest files" come from James's Files (capability ``axf.hub-files@1``, server/hub_files.py);
with Files off the page still opens and those parts say Files is off.
"""
from __future__ import annotations

from .landing import router  # noqa: F401
