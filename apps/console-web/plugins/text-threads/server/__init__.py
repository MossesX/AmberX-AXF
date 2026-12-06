"""Text Threads (server part). Mounted at /api/plugins/text-threads/. The routes live in routes.py.

health.py is optional (the systems check item, added on its own): when the file is there it is loaded, and its
`register_later()` (else `register()`) is called so it can sign up with the systems check. A broken or missing
health.py never stops the routes. AXF_TEXT_THREADS_NO_HEALTH=1 skips it (tests).
"""
import importlib
import os
import sys
from pathlib import Path

from .routes import router  # noqa: F401

health = None
if (Path(__file__).resolve().parent / "health.py").is_file() and not os.environ.get("AXF_TEXT_THREADS_NO_HEALTH"):
    try:
        health = importlib.import_module(f"{__name__}.health")
        _start = getattr(health, "register_later", None) or getattr(health, "register", None)
        if callable(_start):
            _start()
    except Exception as e:  # noqa: BLE001 - the health item is an extra, the routes must still load
        health = None
        print(f"[text-threads] health.py not loaded: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
