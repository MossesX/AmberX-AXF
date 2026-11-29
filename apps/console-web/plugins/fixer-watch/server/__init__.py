"""Fixer watch (server part, fixer-run@1). Mounted at /api/plugins/fixer-watch/. The routes live in routes.py; the
ingest loop (ingest.py) starts with the console and tails the fixer's logs into events.
AXF_FIXER_WATCH_NO_INGEST=1 leaves the loop off (tests drive it by hand)."""
import os

from .routes import router  # noqa: F401
from .ingest import INGEST

if not os.environ.get("AXF_FIXER_WATCH_NO_INGEST"):
    INGEST.start()
