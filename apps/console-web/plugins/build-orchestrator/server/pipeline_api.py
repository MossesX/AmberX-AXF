"""The pipeline status as plugin commands: MCP tools and voice read the same endpoint as REST and the CLI.

The console serves the pipeline status at GET /api/pipeline/status, /events and /service (server/pipeline_status.py:
one snapshot made on the VPS, deploy/pipeline-status). These routes answer from the very same reader, so the plugin
commands pipeline-snapshot / pipeline-events / pipeline-service (MCP tools `pipeline_status`, `pipeline_events`,
`pipeline_service`, and the AmberX voice phrases in their descriptions) cannot say anything REST does not.

  GET /pipeline-status               the snapshot: stages, slot lanes, the active build, gates, held / stopped / failed
  GET /pipeline-events               the activity feed (?since=<cursor> &limit= &build= &service=)
  GET /pipeline-build/{build}        one build in detail: status history, steps, notes, session, PR link, log tail
  GET /pipeline-service              every service: state, last run and result, next run, settings pointer, log tail
  GET /pipeline-service/{service}    one service by id
  POST /pipeline-service/{service}   { action: on | off | run, confirm? }: its switch (the same as REST
                                     POST /api/pipeline/service/<id>; off needs confirm: true)
"""
from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request


def _from_store(build: str, failed: dict[str, Any]) -> dict[str, Any]:
    """The answer for a build the snapshot reader said it could not find: the reader again under the row's stored id
    (a number or alias was asked), else the detail from the row (build_lookup.detail). `failed` when no row has it."""
    import build_lookup  # server/build_lookup.py: the one lookup (build-lookup@1)
    import pipeline_status as PS
    from datetime import datetime, timezone
    try:
        row = build_lookup.find_build(build, deleted=False)
    except Exception:  # noqa: BLE001 - the store can't answer: the reader's own answer stands
        return failed
    if not isinstance(row, dict) or not row.get("id"):
        return failed
    rid = str(row["id"])
    if rid != build:
        again = PS.read_build(rid)
        if again.get("ok"):
            return again
    return {"ok": True, "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "build": build_lookup.detail(row), "source": "builds-store"}


def router_for(actor: Callable[[Request], str] | None = None) -> APIRouter:
    import pipeline_status as PS  # server/pipeline_status.py: the one reader

    r = APIRouter()

    @r.get("/pipeline-status")
    def pipeline_status() -> dict[str, Any]:
        """The whole pipeline in one snapshot (pipeline-snapshot@1), with how fresh it is."""
        out = PS.read_status()
        if not out.get("ok"):
            raise HTTPException(503, out.get("why") or "the pipeline status could not be read")
        return out

    @r.get("/pipeline-events")
    def pipeline_events(since: str = "", limit: int = 100, build: str = "", service: str = "", source: str = "") -> dict[str, Any]:
        """What happened in the pipeline, oldest first; `since` = the cursor of a former answer."""
        out = PS.read_events(since, limit, build, service, source)
        if not out.get("ok"):
            raise HTTPException(503, out.get("why") or "the pipeline's activity feed could not be read")
        return out

    @r.get("/pipeline-build/{build}")
    def pipeline_build(build: str) -> dict[str, Any]:
        """One build in detail: status history, steps, notes, session, PR link and its log tail. The build is found by
        build_lookup.find_build (id or number, whole table, any profile tag: a row tagged 'all' opens); when the
        snapshot reader cannot place a row the store has, the detail is made from the row itself (source builds-store)."""
        out = PS.read_build(build)
        if not out.get("ok") and out.get("code") in ("not_found", "unavailable"):
            out = _from_store(build, out)
        if not out.get("ok"):
            raise HTTPException({"not_found": 404, "invalid": 400}.get(str(out.get("code")), 503), out.get("why") or "the build could not be read")
        return out

    def services(service: str = "") -> dict[str, Any]:
        out = PS.read_services(service)
        if not out.get("ok"):
            raise HTTPException(404 if out.get("code") == "not_found" else 503, out.get("why") or "the services could not be read")
        return out

    @r.get("/pipeline-service")
    def pipeline_services() -> dict[str, Any]:
        """Every pipeline service with its state, runs, settings pointer and log tail."""
        return services()

    @r.get("/pipeline-service/{service}")
    def pipeline_service(service: str) -> dict[str, Any]:
        """One pipeline service by id."""
        return services(service)

    @r.post("/pipeline-service/{service}")
    async def pipeline_service_act(service: str, request: Request) -> dict[str, Any]:
        """Turn a pipeline service on or off, or run it now. Off needs confirm: true."""
        return await PS.switch_from(request, service, actor)

    return r
