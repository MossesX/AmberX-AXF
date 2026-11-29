"""Pipeline Autofixer (server part, autofix@1). Mounted at /api/plugins/pipeline-autofixer/. The routes live in
routes.py; this registers the systems check item (axf.health@1) once the systems check is up.
AXF_AUTOFIX_NO_HEALTH=1 skips the registration (tests register by hand)."""
import os

from .routes import register_later, router  # noqa: F401

if not os.environ.get("AXF_AUTOFIX_NO_HEALTH"):
    register_later()
