"""build-id@1 on the console server: the one endpoint every surface asks for a build ID (framework/spec/BUILD-ID.md).

Brett, Nov 30 2026: one id, made on the VPS the moment a plan is created in Plan Studio. The console never makes an
id: the web app, the MCP tools, the CLI off the VPS and AmberX voice all call this route, and the route runs the one
maker (framework/cli/build-id.mjs → framework/core/build-id.mjs makeBuildId) in Node. Nothing in this file, or anywhere
else in Python, builds an id from a title.

    POST /api/build-id          { title, body?, via?, by?, plan?, under? }   a new plan in Plan Studio and its build ID
                                → { ok, id, record: build-id-record@1, item? }
                                (`plan`: Plan Studio itself asking for the id of the item it is adding: the id only;
                                `under`: the group the plan is filed in, 'Fixes > Lander fixes', made when missing)
    GET  /api/build-id          → { ok, records: [build-id-record@1…] }   every id ever made
    GET  /api/build-id/{id}     → build-id-state@1: valid, made, landed, status, record (provenance), gate, rejection

`via` says which surface asked (button, console, cli, claude, mcp, voice) and is stored on the provenance record.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Body, Depends, HTTPException, Request

SCHEMA = "build-id@1"
ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "framework" / "cli" / "build-id.mjs"
VIAS = ("button", "console", "cli", "claude", "mcp", "voice")  # framework/core/build-id.mjs VIAS, without `migration`
TIMEOUT_S = 90


def run_cli(args: list[str], *, timeout: int = TIMEOUT_S) -> dict[str, Any]:
    """Run the maker's CLI with --json → its one JSON line. Raises RuntimeError with the CLI's own words."""
    proc = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    line = (proc.stdout or "").strip().split("\n")[-1] if (proc.stdout or "").strip() else ""
    try:
        out = json.loads(line) if line else None
    except json.JSONDecodeError:
        out = None
    if not isinstance(out, dict):
        raise RuntimeError((proc.stderr or proc.stdout or "the build ID maker did not answer").strip()[-600:])
    return out


def clean_create(body: Any, *, who: str = "") -> list[str]:
    """The create body → the CLI's arguments. Raises ValueError naming the field that is wrong."""
    if not isinstance(body, dict):
        raise ValueError("send a JSON object: { title, body?, via?, plan? }")
    title = body.get("title")
    if not isinstance(title, str) or not title.strip():
        raise ValueError("title: a build ID needs the plan's title")
    via = body.get("via") or "console"
    if via not in VIAS:
        raise ValueError(f"via: one of {', '.join(VIAS)}")
    args = ["create", title.strip()[:300], "--via", via]
    by = str(body.get("by") or who or "")[:80]
    if by:
        args += ["--by", by]
    for key, cap in (("plan", 200), ("body", 20000), ("under", 300)):
        val = body.get(key)
        if val is not None and not isinstance(val, str):
            raise ValueError(f"{key}: must be text")
        if val:
            args += [f"--{key}", val[:cap]]
    return args


def create(body: Any, *, who: str = "") -> dict[str, Any]:
    out = run_cli(clean_create(body, who=who))
    if not out.get("ok") or not out.get("id"):
        raise RuntimeError(str(out.get("error") or "no build ID was made")[:600])
    return out


def state(build_id: str) -> dict[str, Any]:
    out = run_cli(["get", build_id])
    if not out.get("ok"):
        raise RuntimeError(str(out.get("error") or "the build ID could not be read")[:600])
    return out


def records() -> dict[str, Any]:
    return run_cli(["list"])


def _who(request: Request) -> str:
    user = getattr(request.state, "axf_user", None)
    return str(user.get("name", "") if isinstance(user, dict) else "")[:80]


def router_for(auth: Callable[..., Any]) -> APIRouter:
    router = APIRouter(dependencies=[Depends(auth)])

    @router.post("/api/build-id")
    def build_id_create(request: Request, body: dict = Body(...)) -> dict[str, Any]:
        try:
            return create(body, who=_who(request))
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            raise HTTPException(502, f"no build ID was made: {e}") from e

    @router.get("/api/build-id")
    def build_id_list() -> dict[str, Any]:
        try:
            return records()
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            raise HTTPException(502, str(e)) from e

    @router.get("/api/build-id/{build_id}")
    def build_id_get(build_id: str) -> dict[str, Any]:
        if not build_id or len(build_id) > 200:
            raise HTTPException(400, "id: 1 to 200 characters")
        try:
            return state(build_id)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            raise HTTPException(502, str(e)) from e

    return router
