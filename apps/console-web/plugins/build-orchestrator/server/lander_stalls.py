"""Lander stalls (lander-stalls@1): a lander line repeated pass after pass with no change, as the watchdog saw it.

The lander logs one line per build per pass. When the same line comes back N passes in a row and nothing about the
build changed (the Dec 5 2026 loop: "main is not merged into the build yet" every minute while the build kept the
active place), the watchdog records a stall, acts on it and alerts the phone. These routes read those records and let
someone clear one, which re-arms the watchdog for that build.

Where the rows live: the data-store namespace `lander/stalls`, i.e. the lander's data folder (AXF_LANDER_DIR, else
<console data>/lander) under stalls/, one record per build (`<build>.json`), read and written through the console's
data layer (server/data_store.py). A `stalls.json` beside it holding a list of rows (or {rows: [...]}) is read too.
No folder, no file or an unreadable file is no stalls: an empty list, never an error.

A row: {build, line, passes, since, lastSeenAt, state, action, alertedAt, clearedBy, clearedAt}
  state   open (the watchdog acted or will) | cleared (someone cleared it; the watchdog re-arms for the build)
  action  what the watchdog did about it (merge-main, retry-fetch, release-active, alert-only …)

Routes (mounted at /api/plugins/build-orchestrator; plugin commands read them from this file):
  GET  /lander/stalls                    every stall, newest first (?build=<id> cuts it to one build, ?state= open | cleared)
  GET  /lander/stalls/{build}            one build's stall (404 when there is none)
  POST /lander/stalls/{build}/clear      { confirm: true, why? } → the row with state cleared, clearedBy, clearedAt
"""
from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request

NAMESPACE = "lander/stalls"
FIELDS = ("build", "line", "passes", "since", "lastSeenAt", "state", "action", "alertedAt", "clearedBy", "clearedAt")
STATES = ("open", "cleared")
_BUILD = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$")


def _ds() -> Any:
    import data_store  # the console's data layer (apps/console-web/server), on sys.path wherever this plugin loads
    return data_store


def lander_dir() -> Path:
    """The lander's data folder: AXF_LANDER_DIR, else the console's data folder's lander/ (what deploy/lander/run.mjs uses)."""
    if os.environ.get("AXF_LANDER_DIR"):
        return Path(os.environ["AXF_LANDER_DIR"])
    return _ds()._roots()["data"] / "lander"


def stalls_dir() -> Path:
    return lander_dir() / "stalls"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _row(raw: Any, build: str = "") -> dict[str, Any] | None:
    """A stored record → a row with every field (missing ones None); None when it is not a stall record."""
    if not isinstance(raw, dict):
        return None
    b = str(raw.get("build") or build or "")
    if not _BUILD.match(b):
        return None
    out: dict[str, Any] = {k: raw.get(k) for k in FIELDS}
    out["build"] = b
    try:
        out["passes"] = int(raw.get("passes") or 0)
    except (TypeError, ValueError):
        out["passes"] = 0
    out["state"] = raw.get("state") if raw.get("state") in STATES else ("cleared" if raw.get("clearedAt") else "open")
    return out


def _rows_in(doc: Any) -> list[Any]:
    if isinstance(doc, list):
        return doc
    if isinstance(doc, dict):
        return doc.get("rows") if isinstance(doc.get("rows"), list) else [doc]
    return []


def read_all() -> list[tuple[dict[str, Any], Path]]:
    """Every stall row with the file it came from; nothing (not an error) when the namespace is empty or missing."""
    ds = _ds()
    out: dict[str, tuple[dict[str, Any], Path]] = {}
    single = lander_dir() / "stalls.json"
    for raw in _rows_in(ds.read_json(single, None)):
        r = _row(raw)
        if r:
            out[r["build"]] = (r, single)
    d = stalls_dir()
    try:
        names = ds.list_files(d)
    except Exception:  # noqa: BLE001 — an unreachable store is no stalls on this screen, never a 500
        names = []
    for rel in names:
        if "/" in rel or not rel.endswith(".json"):
            continue
        r = _row(ds.read_json(d / rel, None), rel[: -len(".json")])
        if r:
            out[r["build"]] = (r, d / rel)  # a build's own file wins over the shared list
    return sorted(out.values(), key=lambda x: str(x[0].get("lastSeenAt") or x[0].get("since") or ""), reverse=True)


def list_stalls(build: str = "", state: str = "") -> list[dict[str, Any]]:
    return [r for r, _ in read_all() if (not build or r["build"] == build) and (not state or r["state"] == state)]


def get_stall(build: str) -> tuple[dict[str, Any], Path] | None:
    return next(((r, f) for r, f in read_all() if r["build"] == build), None)


def clear_stall(build: str, by: str, why: str = "") -> dict[str, Any] | None:
    """Mark a build's stall cleared (who, when): the watchdog sees state cleared and re-arms for the build."""
    hit = get_stall(build)
    if not hit:
        return None
    row, path = hit
    ds = _ds()
    new = {**row, "state": "cleared", "clearedBy": by, "clearedAt": _now()}
    if why:
        new["clearedWhy"] = why[:300]
    if path.name == "stalls.json":
        doc = ds.read_json(path, None)
        rows = _rows_in(doc)
        rows = [({**x, **new} if isinstance(x, dict) and str(x.get("build") or "") == build else x) for x in rows]
        ds.write_json(path, {**doc, "rows": rows} if isinstance(doc, dict) and isinstance(doc.get("rows"), list) else rows, indent=1)
    else:
        cur = ds.read_json(path, {})
        ds.write_json(path, {**(cur if isinstance(cur, dict) else {}), **new}, indent=1)
    return {k: new.get(k) for k in FIELDS}


def _check_build(build: str) -> str:
    if not _BUILD.match(build or ""):
        raise HTTPException(400, f"{build!r} is not a build id")
    return build


def router_for(actor: Callable[[Request], str]) -> APIRouter:
    r = APIRouter()

    @r.get("/lander/stalls")
    def lander_stalls(build: str = "", state: str = "") -> dict[str, Any]:
        """Lander stalls: a lander line repeated pass after pass with no change, with what the watchdog did and whether it alerted. Filter with build=<id> or state=open|cleared; no stalls is an empty list."""
        if build:
            _check_build(build)
        if state and state not in STATES:
            raise HTTPException(400, f"state is one of {', '.join(STATES)}")
        rows = list_stalls(build, state)
        return {"ok": True, "namespace": NAMESPACE, "stalls": rows, "total": len(rows), "open": sum(1 for x in rows if x["state"] == "open")}

    @r.get("/lander/stalls/{build}")
    def lander_stall(build: str) -> dict[str, Any]:
        """One build's lander stall: the repeated line, how many passes, since when, the watchdog's action and alert, and who cleared it."""
        hit = get_stall(_check_build(build))
        if not hit:
            raise HTTPException(404, f"no lander stall for {build}")
        return {"ok": True, "stall": hit[0]}

    @r.post("/lander/stalls/{build}/clear")
    async def lander_stall_clear(build: str, request: Request) -> dict[str, Any]:
        """Clear a build's lander stall so the watchdog re-arms for it; records who cleared it and when. Needs confirm: true."""
        _check_build(build)
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 — no body is an empty request
            body = {}
        if not isinstance(body, dict) or body.get("confirm") is not True:
            raise HTTPException(409, "clearing a stall re-arms the watchdog for this build: send confirm: true")
        name = actor(request) if actor else ""
        by = f"console:{name}" if name else str(body.get("by") or "api")[:80]
        row = clear_stall(build, by, str(body.get("why") or ""))
        if row is None:
            raise HTTPException(404, f"no lander stall for {build}")
        return {"ok": True, "stall": row}

    return r
