"""Watchdog (server part). Mounted at /api/plugins/watchdog/."""
from .dead_line_routes import router  # noqa: F401  the dead-line rule's routes (dead_line_routes.py)
