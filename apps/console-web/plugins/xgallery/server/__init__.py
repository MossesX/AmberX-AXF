"""X Gallery console plugin (server part). Mounted at /api/plugins/xgallery/. The routes live in routes.py: a relay
to the gallery's own API with the owner service token, the status the overview shows, and the restart through
Coolify. The systems check item `xgallery.up` (axf.health@1) is registered once the systems check is up.
AXF_XGALLERY_NO_HEALTH=1 skips the registration (tests do it by hand)."""
import os

from .routes import register_later, router  # noqa: F401

if not os.environ.get("AXF_XGALLERY_NO_HEALTH"):
    register_later()
