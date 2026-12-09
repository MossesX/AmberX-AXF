"""Asset designer: storage for designed assets. Routes under /api/plugins/asset-designer/ (console token, 404 when disabled).

Every asset designed in the console is kept as a standard asset@1 file in the plugin's data folder
(lifecycle dataDir: `.axf-console/plugins/asset-designer/assets/<type>/<id>.json`), so it follows you to every
browser and loads in any AXF app. A save passes the framework validator first (the build engine's, through
store_validate.mjs): an invalid asset is never written. Built-in assets are never changed: a designed asset cannot
reuse the id of an asset the framework, the console or a plugin ships. Any type `framework/schemas/asset-types.json`
registers is accepted (a type added later needs nothing here), access policies excepted. Nothing here names
another plugin.

Routes (each one is a plugin command, plugin-commands@1):
  GET    /assets[?type=]          designed assets                  GET    /assets/{t}/{iid}   one designed asset
  POST   /assets {asset}          validate, then create or replace (last save wins)
  PUT    /assets/{t}/{iid} {…}    validate, then replace an existing one (type and id come from the path)
  DELETE /assets/{t}/{iid}        remove                           GET    /builtin/{t}        ids a designed asset may not take

The plugin's `server/__init__.py` mounts this module's `router` (`router.include_router(store.router)`).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import JSONResponse

import console_context as cx
import axf_framework  # noqa: F401 — framework/python on sys.path
from axf_server import storage

router = APIRouter()
HERE = Path(__file__).resolve().parent
FOLDER = "asset-designer"
TYPE_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
DEFAULT_ID_PATTERN = r"^[a-z0-9][a-z0-9-]{1,47}$"
PREVIEW = "ad-preview-"  # the designer's live-preview ids: never saved
NEVER = {"uac-policy"}  # access policies are not designed here
MAX_BYTES = 400_000
MAX_ASSETS = 2000
_lock = threading.Lock()
_spec_cache: tuple[float, dict[str, Any]] | None = None


def data_dir() -> Path:
    return Path(os.environ.get("AXF_ASSET_DESIGNER_DIR") or (cx.ROOT / ".axf-console" / "plugins" / FOLDER))


def assets_dir() -> Path:
    return data_dir() / "assets"


def spec() -> dict[str, Any]:
    """framework/schemas/asset-types.json (the single source of truth for asset types), re-read when it changes."""
    global _spec_cache
    f = cx.ROOT / "framework" / "schemas" / "asset-types.json"
    try:
        mtime = f.stat().st_mtime
        if _spec_cache is None or _spec_cache[0] != mtime:
            _spec_cache = (mtime, json.loads(f.read_text("utf-8")))
        return _spec_cache[1]
    except (OSError, ValueError):
        return {}


def known_type(t: Any) -> bool:
    return isinstance(t, str) and bool(TYPE_RE.match(t)) and t not in NEVER and t in spec().get("types", {})


def id_re() -> re.Pattern[str]:
    pattern = (spec().get("envelope") or {}).get("idPattern")
    try:
        return re.compile(pattern if isinstance(pattern, str) and pattern else DEFAULT_ID_PATTERN)
    except re.error:
        return re.compile(DEFAULT_ID_PATTERN)


def builtin_dirs(t: str) -> list[Path]:
    """Where shipped assets of a type live: the framework, the console (own, baked, overrides) and every plugin folder."""
    web = cx.ROOT / "apps" / "console-web"
    dirs = [cx.ROOT / "framework" / "assets" / t, web / "src" / "assets" / t, web / "src" / "axf" / "assets" / t, web / "src" / "assets-overrides" / t]
    plugins = web / "plugins"
    dirs += sorted(plugins.glob(f"[!_.]*/assets/{t}")) if plugins.is_dir() else []
    return dirs


def builtin_ids(t: str) -> set[str]:
    out: set[str] = set()
    for base in builtin_dirs(t):
        for f in base.glob("*.json") if base.is_dir() else []:
            try:
                a = json.loads(f.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(a, dict) and isinstance(a.get("id"), str):
                out.add(a["id"])
    return out


def clean(raw: Any) -> dict[str, Any]:
    """Check the asset@1 envelope (the data is checked by the framework validator); keep only known envelope keys."""
    if not isinstance(raw, dict) or raw.get("$axf") != "asset@1":
        raise HTTPException(400, "not an asset@1 file")
    t, iid = raw.get("type"), raw.get("id")
    if not known_type(t):
        raise HTTPException(400, f"unknown or excluded asset type: {t!r}")
    if not isinstance(iid, str) or not id_re().match(iid) or iid.startswith(PREVIEW):
        raise HTTPException(400, "id must be 2 to 48 lowercase letters, digits and dashes, starting with a letter or digit")
    if iid in builtin_ids(t):
        raise HTTPException(409, f"{iid} is a built-in {t}; save under another id")
    if not isinstance(raw.get("data"), dict):
        raise HTTPException(400, "data must be an object")
    name = str(raw.get("name") or iid).strip()[:120] or iid
    tags = [str(x)[:40] for x in (raw.get("tags") or []) if isinstance(x, (str, int))][:20] if isinstance(raw.get("tags"), list) else []
    out: dict[str, Any] = {"$axf": "asset@1", "type": t, "id": iid, "name": name, "version": str(raw.get("version") or "1.0.0")[:20],
                           "description": str(raw.get("description") or "")[:500], "author": str(raw.get("author") or "")[:80], "tags": tags, "data": raw["data"]}
    if isinstance(raw.get("roll"), bool):
        out["roll"] = raw["roll"]
    if len(json.dumps(out)) > MAX_BYTES:
        raise HTTPException(413, f"asset is larger than {MAX_BYTES // 1000} KB")
    return out


def validate(asset: dict[str, Any]) -> list[str]:
    """What the framework validator says is wrong with the asset ([] = valid). 503 when the validator cannot run."""
    try:
        proc = subprocess.run(["node", str(HERE / "store_validate.mjs")], input=json.dumps({"asset": asset}), cwd=str(cx.ROOT),
                              capture_output=True, text=True, timeout=60)
        lines = proc.stdout.strip().splitlines()
        res = json.loads(lines[-1]) if lines else None
    except (OSError, subprocess.TimeoutExpired, ValueError) as e:
        raise HTTPException(503, f"the framework validator did not answer: {e}") from e
    if not isinstance(res, dict) or not isinstance(res.get("ok"), bool):
        raise HTTPException(503, "the framework validator did not answer: " + (proc.stderr or proc.stdout).strip()[-600:])
    errors = [str(e) for e in res.get("errors") or []]
    return [] if res["ok"] else errors or ["the asset is not valid"]


def _invalid(errors: list[str]) -> JSONResponse:
    more = f" (+{len(errors) - 1} more)" if len(errors) > 1 else ""
    return JSONResponse({"detail": f"not saved, the asset is not valid: {errors[0]}{more}", "errors": errors}, status_code=422)


def _path(t: str, iid: str) -> Path:
    if not known_type(t) or not id_re().match(iid or ""):
        raise HTTPException(404, "no such designed asset")
    return assets_dir() / t / f"{iid}.json"


def saved(t: str | None = None) -> list[dict[str, Any]]:
    """Every designed asset (of one type), sorted by type then id. Files that are not asset@1 of their folder's type are skipped."""
    root = assets_dir()
    if not root.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for d in sorted(p for p in root.iterdir() if p.is_dir() and (t is None or p.name == t)):
        for f in sorted(d.glob("*.json")):
            try:
                a = json.loads(f.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(a, dict) and a.get("$axf") == "asset@1" and a.get("type") == d.name and a.get("id") == f.stem:
                out.append(a)
    return out


def _save(asset: dict[str, Any], *, must_exist: bool) -> Any:
    errors = validate(asset)
    if errors:
        return _invalid(errors)
    with _lock:
        p = _path(asset["type"], asset["id"])
        existed = p.exists()
        if must_exist and not existed:
            raise HTTPException(404, "no such designed asset")
        if not existed and len(saved()) >= MAX_ASSETS:
            raise HTTPException(409, f"at most {MAX_ASSETS} designed assets; delete some first")
        storage.write_json(p, asset)  # atomic, 0600, folder 0700
    return {"asset": asset, "created": not existed}


@router.get("/assets")
def list_assets(type: str | None = None) -> dict[str, Any]:  # noqa: A002 — the query parameter is `type`
    """Every asset designed in the console (optionally one type), as asset@1 files ready to register."""
    if type is not None and not known_type(type):
        raise HTTPException(400, f"unknown or excluded asset type: {type!r}")
    items = saved(type)
    return {"items": items, "count": len(items), "origin": FOLDER}


@router.get("/assets/{t}/{iid}")
def get_asset(t: str, iid: str) -> dict[str, Any]:
    """One designed asset."""
    p = _path(t, iid)
    a = storage.read_json(p, None) if p.exists() else None
    if not isinstance(a, dict):
        raise HTTPException(404, "no such designed asset")
    return {"asset": a}


@router.post("/assets")
def save_asset(body: dict = Body(...)) -> Any:
    """Save a designed asset ({asset}): validated against its schema first, a built-in id is refused, an existing one is replaced."""
    return _save(clean(body.get("asset")), must_exist=False)


@router.put("/assets/{t}/{iid}")
def update_asset(t: str, iid: str, body: dict = Body(...)) -> Any:
    """Replace an existing designed asset; the type and id come from the path."""
    if not _path(t, iid).exists():
        raise HTTPException(404, "no such designed asset")
    raw = body.get("asset") if isinstance(body.get("asset"), dict) else body
    return _save(clean({**raw, "type": t, "id": iid}), must_exist=True)


@router.delete("/assets/{t}/{iid}")
def delete_asset(t: str, iid: str) -> dict[str, Any]:
    """Delete a designed asset."""
    with _lock:
        p = _path(t, iid)
        if not p.exists():
            raise HTTPException(404, "no such designed asset")
        p.unlink()
        try:
            p.parent.rmdir()  # an emptied type folder leaves nothing behind
        except OSError:
            pass
    return {"ok": True, "type": t, "id": iid}


@router.get("/builtin/{t}")
def builtin(t: str) -> dict[str, Any]:
    """The ids of a type's built-in assets: the ones a designed asset may not take."""
    if not known_type(t):
        raise HTTPException(400, f"unknown or excluded asset type: {t!r}")
    return {"type": t, "ids": sorted(builtin_ids(t))}
