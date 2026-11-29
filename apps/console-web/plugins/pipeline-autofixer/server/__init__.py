"""Pipeline Autofixer (server part, autofix@1). Mounted at /api/plugins/pipeline-autofixer/. The routes live in
routes.py; this registers the systems check item (axf.health@1) once the systems check is up and provides
axf.fixer-source@1, so Fixer Watch follows this session and shows every merge, retry and undo it records.
AXF_AUTOFIX_NO_HEALTH=1 skips both registrations (tests register by hand)."""
import os

from .routes import provide_fixer_source, register_later, router  # noqa: F401

if not os.environ.get("AXF_AUTOFIX_NO_HEALTH"):
    register_later()
    provide_fixer_source()
