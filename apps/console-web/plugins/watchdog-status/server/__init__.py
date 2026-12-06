"""Watchdog status (server part, watchdog-status@1). Mounted at /api/plugins/watchdog-status/. The routes live in
routes.py; the stuck-build watch starts with the console and tells Brett's phone the first time a build is seen
standing still. AXF_WATCHDOG_STATUS_NO_WATCH=1 leaves the watch off (tests run a pass by hand)."""
import os

from .routes import WATCH, router  # noqa: F401

if not os.environ.get("AXF_WATCHDOG_STATUS_NO_WATCH"):
    WATCH.start()
