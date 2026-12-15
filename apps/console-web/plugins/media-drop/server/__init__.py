"""Server part of the Media Drop console plugin. Mounted at /api/plugins/media-drop/.

Every route here requires the console token (for every method) and answers 404 while the plugin is
disabled; the console adds both checks when it mounts the router. So far: the skeleton's status read.
"""
import json
from pathlib import Path

from fastapi import APIRouter

router = APIRouter()

_MANIFEST = Path(__file__).resolve().parent.parent / "plugin.json"

# The parts of Media Drop and whether each is built yet; a part turns true in the step that builds it.
PARTS: dict[str, bool] = {"uploads": False, "voiceCut": False, "hubService": False}


@router.get("/status")
def status() -> dict:
    """Which parts are built, and the version."""
    manifest = json.loads(_MANIFEST.read_text(encoding="utf-8"))
    return {"ok": True, "name": manifest["name"], "version": manifest["version"], "parts": dict(PARTS)}
