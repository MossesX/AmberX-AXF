"""The app config of a hub's pages container (hub-app@1, assets/<name>.json).

James's pages container (axhub-james-web) is built from the Dev Console's code but is its own app. Its compose file
names its app config in ``AXF_HUB_APP`` (``james-app`` = assets/james-app.json); the page asks for it at start
(GET /api/plugins/hub-landing/device/app) and web/app.ts applies it: no application menu, no plugin's application-menu
items, nothing that points at Brett's console.

Open like the other device routes (no console token, no hub session): the page needs it before anybody is signed in,
the admin login included, and it holds nothing private (a file that ships in the repo). A console with no
``AXF_HUB_APP`` (Brett's) answers ``{"app": null}`` and stays the Dev Console.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from fastapi.responses import JSONResponse

from .login_guard import device_router

SCHEMA = "hub-app@1"
ENV = "AXF_HUB_APP"
ASSETS = Path(__file__).resolve().parent.parent / "assets"
_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")


def app_config(env: Any = None) -> dict[str, Any] | None:
    """The app config this container runs as, or None (no AXF_HUB_APP, or a name with no valid file behind it)."""
    name = ((os.environ if env is None else env).get(ENV) or "").strip()
    if not _NAME.match(name):
        return None
    try:
        doc = json.loads((ASSETS / f"{name}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(doc, dict) or doc.get("$axf") != SCHEMA or not isinstance(doc.get("id"), str):
        return None
    return doc


@device_router.get("/app")
def device_app() -> JSONResponse:
    """Which app this container is: its app config, or null for the Dev Console itself."""
    return JSONResponse({"app": app_config()}, headers={"cache-control": "no-store"})
