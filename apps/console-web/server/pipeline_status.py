"""The pipeline status on the console server (pipeline-snapshot@1, deploy/pipeline-status).

One snapshot of the whole pipeline, made on the VPS: every build on its stage (Pending through Installed on the VPS),
the agent slot lanes, the active build, every gate with its state and last trip, what is held, stopped or failed and
for how long, and `generatedAt` so a reader can tell fresh from stale.

    GET /api/pipeline/status      → { ok, snapshot: pipeline-snapshot@1, fresh, ageSec, maxAgeSec, source }
    GET /api/pipeline/build/<id>  → { ok, build, generatedAt }: one build in detail (status history, steps, notes,
                                    session, PR link, the tail of its session log); 404 for an id nobody has
    GET /api/pipeline/service     → { ok, services, generatedAt, fresh } (the services section of the same snapshot)
    GET /api/pipeline/service/<id>  → { ok, service, generatedAt, fresh } (404 for an id nobody has)
    GET /api/pipeline/events      → { ok, events, cursor, generatedAt, sources } (pipeline-events@1): the activity feed
                                    from the builds journal, the lander log and the watchdog log. ?since=<cursor> gives
                                    only what happened since; ?limit= ?build= ?service= ?source= narrow it

Where the answer comes from (`source`):
  live        this server is on the VPS host (AXF_PIPELINE_STATUS_HOST=1): the snapshot is made now
  host-file   the console's container: the snapshot the VPS wrote last (every minute, axf-pipeline-status.timer). A
              stale one is still answered, with fresh: false, so the screen can say "VPS not reachable, last data hh:mm"
  console     the VPS has written none yet: the console makes one from what it can read itself (the builds store);
              the parts only the host knows are named in snapshot.missing

`ok: false` (503) only when there is nothing to answer at all. Every route runs the same CLI
(deploy/pipeline-status/status.mjs) the shell, MCP and voice use. Read-only.
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Depends, HTTPException

SCHEMA = "pipeline-snapshot@1"
ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "deploy" / "pipeline-status" / "status.mjs"
CACHE_S = 5  # a screen polling every few seconds costs one read, not one per poll

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "value": None}


def run(*args: str, timeout: int = 60) -> dict[str, Any] | None:
    """One status.mjs command → its JSON answer, or None when it could not run or said nothing readable."""
    try:
        p = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        return None
    return out if isinstance(out, dict) else None


def on_host() -> bool:
    return os.environ.get("AXF_PIPELINE_STATUS_HOST") == "1"


def read_status() -> dict[str, Any]:
    """The answer of GET /api/pipeline/status (see the module text), cached for a few seconds."""
    with _lock:
        if _cache["value"] is not None and time.monotonic() - _cache["at"] < CACHE_S:
            return _cache["value"]
    if on_host():
        r = run("show")
    else:
        r = run("last", timeout=20)
        if not r or not r.get("ok"):
            live = run("show")
            if live and live.get("ok"):
                live["source"] = "console"
                snap = live.get("snapshot") or {}
                snap["missing"] = [*(snap.get("missing") or []), "the VPS has not written a pipeline status yet: this one is made by the console from what it can read"]
                r = live
    if not r or not r.get("ok") or (r.get("snapshot") or {}).get("$axf") != SCHEMA:
        r = {"ok": False, "why": str((r or {}).get("why") or "the pipeline status could not be read"), "source": (r or {}).get("source", "")}
    with _lock:
        _cache.update(at=time.monotonic(), value=r)
    return r


def read_events(since: str = "", limit: int = 100, build: str = "", service: str = "", source: str = "") -> dict[str, Any]:
    """The activity feed (pipeline-events@1) → { ok, events, cursor, generatedAt, sources }, or { ok: False, why }."""
    args = ["events", "--limit", str(max(1, min(500, int(limit or 100))))]
    for name, value in (("since", since), ("build", build), ("service", service), ("source", source)):
        if value:
            args += [f"--{name}", str(value)[:600]]
    out = run(*args, timeout=60)
    if not out or not out.get("ok") or out.get("$axf") != "pipeline-events@1":
        return {"ok": False, "why": "the pipeline's activity feed could not be read"}
    return out


def read_services(service: str = "") -> dict[str, Any]:
    """The services section of the snapshot → { ok, services | service, generatedAt, fresh, ageSec, source }. One
    service by its id (`lander`, `check-in`, `gate-drill`, a unit name); an id nobody has is { ok: False, code: not_found }."""
    st = read_status()
    if not st.get("ok"):
        return {"ok": False, "code": "unavailable", "why": st.get("why") or "the pipeline status could not be read"}
    snap = st["snapshot"]
    services = snap.get("services")
    meta = {"generatedAt": snap.get("generatedAt"), "fresh": st.get("fresh"), "ageSec": st.get("ageSec"), "source": st.get("source")}
    if services is None:
        return {"ok": False, "code": "unavailable", "why": "the services could not be read on this host (the VPS writes them with the pipeline status every minute)", **meta}
    if not service:
        return {"ok": True, "services": services, **meta}
    hit = next((s for s in services if s.get("id") == service or s.get("unit") in (service, f"{service}.timer", f"cron:{service}")), None)
    if hit is None:
        return {"ok": False, "code": "not_found", "why": f'no service "{service}" (the services: {", ".join(s.get("id", "") for s in services)})', **meta}
    return {"ok": True, "service": hit, **meta}


def read_build(build: str) -> dict[str, Any]:
    """One build in detail → { ok, build, generatedAt } (status history, steps, notes, session, PR link, log tail), or
    { ok: False, code: not_found | invalid | unavailable, why }."""
    b = str(build or "")
    if not b or len(b) > 200 or not all(ch.isalnum() or ch in "-_." for ch in b):
        return {"ok": False, "code": "invalid", "why": "bad build id"}
    out = run("build", b, timeout=60)
    if not out:
        return {"ok": False, "code": "unavailable", "why": "the build could not be read"}
    return out


def router_for(auth: Callable[..., Any]) -> APIRouter:
    r = APIRouter(dependencies=[Depends(auth)])

    @r.get("/api/pipeline/status")
    def pipeline_status() -> dict[str, Any]:
        """The pipeline in one snapshot: stages, slot lanes, the active build, gates, held / stopped / failed, generatedAt."""
        out = read_status()
        if not out.get("ok"):
            raise HTTPException(503, out.get("why") or "the pipeline status could not be read")
        return out

    @r.get("/api/pipeline/events")
    def pipeline_events(since: str = "", limit: int = 100, build: str = "", service: str = "", source: str = "") -> dict[str, Any]:
        """The activity feed (pipeline-events@1): what happened, oldest first, from the builds journal, the lander log and
        the watchdog log. `since` = the cursor a former answer gave (none = the newest `limit`); `build` / `service` /
        `source` filter. → { ok, events, cursor, generatedAt, sources }."""
        out = read_events(since, limit, build, service, source)
        if not out.get("ok"):
            raise HTTPException(503, out.get("why") or "the pipeline's activity feed could not be read")
        return out

    def _services(service: str = "") -> dict[str, Any]:
        out = read_services(service)
        if not out.get("ok"):
            raise HTTPException(404 if out.get("code") == "not_found" else 503, out.get("why") or "the services could not be read")
        return out

    @r.get("/api/pipeline/build/{build}")
    def pipeline_build(build: str) -> dict[str, Any]:
        """One build in detail: status history, steps, last notes, session, PR link and the tail of its session log."""
        out = read_build(build)
        if not out.get("ok"):
            raise HTTPException({"not_found": 404, "invalid": 400}.get(str(out.get("code")), 503), out.get("why") or "the build could not be read")
        return out

    @r.get("/api/pipeline/service")
    def pipeline_services() -> dict[str, Any]:
        """Every pipeline service: state, last run and result, next run, a settings pointer and a log tail."""
        return _services()

    @r.get("/api/pipeline/service/{service}")
    def pipeline_service(service: str) -> dict[str, Any]:
        """One service by id (lander, check-in, gate-drill, orchestrator-tick, a unit name)."""
        return _services(service)

    return r
