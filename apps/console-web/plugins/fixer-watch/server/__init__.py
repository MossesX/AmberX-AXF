"""Fixer watch (server part, fixer-run@1). Mounted at /api/plugins/fixer-watch/. The routes live in routes.py; the
ingest loop (ingest.py) starts with the console and tails the fixer's logs into events, and the systems check item
(axf.health@1) is registered once the systems check is up.
AXF_FIXER_WATCH_NO_INGEST=1 leaves the loop off and AXF_FIXER_WATCH_NO_HEALTH=1 skips the registration (tests do
both by hand)."""
import os

from .routes import register_later, router  # noqa: F401
from .ingest import INGEST

if not os.environ.get("AXF_FIXER_WATCH_NO_INGEST"):
    INGEST.start()
if not os.environ.get("AXF_FIXER_WATCH_NO_HEALTH"):
    register_later()
