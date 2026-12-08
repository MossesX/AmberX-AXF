"""Server part of the Features viewer console plugin (rule 30). Mounted at /api/plugins/features-viewer/.

Reads the features table (features@1, framework/core/features.mjs): one row per feature in the data-store@1 namespace
`features`, stored as `features/<id>.json`. Locally that is <projects>/amberx-axf/_data/features/<id>.json
(AXF_FEATURES_DIR overrides the folder, for tests); every read goes through the console's data layer
(server/data_store.py), so the namespace's mode (local, shadow, cutover) decides where the rows come from.
Nothing here writes a row: the table is written by framework/cli/features.mjs only.

Routes (read-only; the console adds the token check and the 404 while the plugin is off):
  GET /features?q=&status=&kind=     every matching row, compact (the grid's columns), plus counts per status
  GET /features/{fid}                one whole row (404 when there is none)
  GET /summary                       counts per status and kind, how many rows, when the table was read

No folder or an unreadable store is an empty table: rows [] with `available: false`, never a 500.
"""
from __future__ import annotations

import os
import re
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

router = APIRouter()

NAMESPACE = "features"
SCHEMA = "features@1"
STATUSES = ("built", "partial", "placeholder", "planned", "shipped")
KINDS = ("catalog", "shipped", "manual")
# what the grid shows of a row; the whole row comes from GET /features/{fid}
COMPACT = ("id", "title", "status", "kind", "area", "category", "module", "plugin", "app", "wave", "build", "branch", "pr", "source", "shippedAt", "updatedAt", "notes")
_ID = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$")
_CACHE_S = 5.0
_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "dir": "", "rows": None, "available": False}


def _ds() -> Any:
    import data_store  # the console's data layer (apps/console-web/server), on sys.path wherever this plugin loads
    return data_store


def features_dir() -> Path:
    """The namespace's local folder: AXF_FEATURES_DIR, else <projects>/amberx-axf/_data/features (data-store-paths.json)."""
    if os.environ.get("AXF_FEATURES_DIR"):
        return Path(os.environ["AXF_FEATURES_DIR"])
    return _ds()._roots()["projects"] / "amberx-axf" / "_data" / NAMESPACE


def norm(doc: Any, fid: str = "") -> dict[str, Any] | None:
    """A stored row → the row with every column the grid reads; None for something that is not a feature row.
    Same reading as framework/core/features.mjs norm(): an unknown status reads as planned, an unknown kind as manual."""
    if not isinstance(doc, dict):
        return None
    rid = doc.get("id") if isinstance(doc.get("id"), str) and _ID.match(doc["id"]) else fid
    if not rid or not _ID.match(rid):
        return None
    out = dict(doc)
    out["id"] = rid
    out["title"] = str(doc.get("title") or rid)
    out["status"] = doc.get("status") if doc.get("status") in STATUSES else "planned"
    out["kind"] = doc.get("kind") if doc.get("kind") in KINDS else "manual"
    for k in ("area", "category", "module", "plugin", "app", "build", "branch", "source", "shippedAt", "updatedAt", "notes"):
        v = doc.get(k)
        out[k] = v if isinstance(v, str) else ("" if v is None else str(v))
    for k in ("wave", "pr"):
        try:
            out[k] = max(0, int(doc.get(k) or 0))
        except (TypeError, ValueError):
            out[k] = 0
    return out


def read_rows(fresh: bool = False) -> tuple[list[dict[str, Any]], bool]:
    """Every row in the namespace (sorted by title) and whether the store could be read. Kept for a few seconds."""
    d = features_dir()
    with _lock:
        if not fresh and _cache["rows"] is not None and _cache["dir"] == str(d) and time.time() - _cache["at"] < _CACHE_S:
            return _cache["rows"], _cache["available"]
    ds = _ds()
    rows: list[dict[str, Any]] = []
    try:
        names = ds.list_files(d)
        available = True
    except Exception:  # noqa: BLE001 — an unreachable store is an empty table on this screen, never a 500
        names, available = [], False
    if available and not names and not d.exists():
        available = False  # the table was never imported here
    for rel in names:
        if "/" in rel or not rel.endswith(".json"):
            continue
        try:
            r = norm(ds.read_json(d / rel, None), rel[: -len(".json")])
        except Exception:  # noqa: BLE001 — one unreadable row is skipped, not the whole table
            r = None
        if r:
            rows.append(r)
    rows.sort(key=lambda r: (r["title"].lower(), r["id"]))
    with _lock:
        _cache.update(at=time.time(), dir=str(d), rows=rows, available=available)
    return rows, available


def matches(r: dict[str, Any], q: str) -> bool:
    """Every word of `q` is in the row's id, title, area, category, module, plugin, app, build, branch, notes or #PR."""
    words = [w for w in q.lower().split() if w]
    if not words:
        return True
    hay = " ".join(str(r.get(k) or "") for k in ("id", "title", "area", "category", "module", "plugin", "app", "build", "branch", "notes")).lower()
    if r.get("pr"):
        hay += f" #{r['pr']} {r['pr']}"
    return all(w in hay for w in words)


def _counts(rows: list[dict[str, Any]], field: str, keys: tuple[str, ...]) -> dict[str, int]:
    out = {k: 0 for k in keys}
    for r in rows:
        out[r[field]] = out.get(r[field], 0) + 1
    return out


@router.get("/features")
def list_features(q: str = "", status: str = "", kind: str = "", fresh: bool = False) -> dict[str, Any]:
    if status and status not in STATUSES:
        raise HTTPException(400, f"status is one of {', '.join(STATUSES)}")
    if kind and kind not in KINDS:
        raise HTTPException(400, f"kind is one of {', '.join(KINDS)}")
    rows, available = read_rows(fresh)
    searched = [r for r in rows if matches(r, q[:200]) and (not kind or r["kind"] == kind)]
    hits = [r for r in searched if not status or r["status"] == status]
    return {"$axf": SCHEMA, "namespace": NAMESPACE, "available": available, "total": len(rows), "count": len(hits),
            "byStatus": _counts(searched, "status", STATUSES), "statuses": list(STATUSES),
            "features": [{k: r.get(k) for k in COMPACT} for r in hits]}


@router.get("/features/{fid}")
def get_feature(fid: str) -> dict[str, Any]:
    if not _ID.match(fid):
        raise HTTPException(400, "not a feature id")
    rows, _ = read_rows()
    for r in rows:
        if r["id"] == fid:
            return {"ok": True, "feature": r}
    raise HTTPException(404, f"no feature {fid}")


@router.get("/summary")
def summary() -> dict[str, Any]:
    rows, available = read_rows()
    return {"namespace": NAMESPACE, "available": available, "total": len(rows),
            "byStatus": _counts(rows, "status", STATUSES), "byKind": _counts(rows, "kind", KINDS),
            "readAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(_cache["at"] or time.time()))}
