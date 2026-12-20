"""The app config of a hub's pages container (hub-app@1, assets/<name>.json).

James's pages container (axhub-james-web) is built from the Dev Console's code but is its own app. Its compose file
names its app config in ``AXF_HUB_APP`` (``james-app`` = assets/james-app.json); the page asks for it at start
(GET /api/plugins/hub-landing/device/app) and web/app.ts applies it: no application menu, no plugin's application-menu
items, nothing that points at Brett's console.

Open like the other device routes (no console token, no hub session): the page needs it before anybody is signed in,
the admin login included, and it holds nothing private (a file that ships in the repo). A console with no
``AXF_HUB_APP`` (Brett's) answers ``{"app": null}`` and stays the Dev Console.

No Dev Console plugin (Brett, Dec 20 2026: "Get rid of all the plugins. He's gonna build his own."): an app config with
``plugins: {own: [...], others: false}`` runs only its own plugins. Every other plugin in the image is switched off in
this container (``hold_plugins``, through the console's own switch, so its routes, commands, menu items and settings
are gone like any plugin that is off) each time the page asks which app it is, so one that was switched on again, or
that a newer image added, never stays on. Brett's console has no app config and nothing is switched there.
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


def own_plugins(doc: Any) -> list[str] | None:
    """The plugin folders an app config keeps, or None when it doesn't limit plugins (no app, or others not false)."""
    p = doc.get("plugins") if isinstance(doc, dict) else None
    if not isinstance(p, dict) or p.get("others") is not False or not isinstance(p.get("own"), list):
        return None
    return [f for f in p["own"] if isinstance(f, str) and _NAME.match(f)]


def hold_plugins(doc: Any, cx: Any = None) -> dict[str, list[str]] | None:
    """Switch off every plugin that is not the app's own. Answers what runs now and what was switched off just now,
    or None when the app config doesn't limit plugins (nothing is touched)."""
    own = own_plugins(doc)
    if own is None:
        return None
    if cx is None:
        import console_context as cx  # the console's context for plugins (PLUGINS, plugin_enabled, set_plugin_enabled)
    off: list[str] = []
    for folder in sorted(cx.PLUGINS):
        if folder not in own and cx.plugin_enabled(folder):
            cx.set_plugin_enabled(folder, False)
            off.append(folder)
    if off:
        cx.log("plugins", f"{doc.get('name', 'This app')} runs only its own plugins: switched off {', '.join(off)}")
    return {"on": [f for f in own if f in cx.PLUGINS and cx.plugin_enabled(f)], "switchedOff": off}


@device_router.get("/app")
def device_app() -> JSONResponse:
    """Which app this container is: its app config, or null for the Dev Console itself."""
    doc = app_config()
    held = hold_plugins(doc)
    return JSONResponse({"app": doc, **({"plugins": held} if held is not None else {})}, headers={"cache-control": "no-store"})
