"""The gate drill (gate-drill@1) on the console: the last report and a run on demand.

Every night the VPS proves that each pipeline gate still catches what it must: the thing a gate is there to stop is
planted in a sandbox (a temp builds store, fakes for tmux, GitHub and the Claude accounts; never the live store) and
the real gate code is run against it (deploy/gate-drill/drill.mjs). Each gate is `caught` or `missed`; a miss sends
one phone alert (notify type gate-drill.miss). Every route runs that same CLI, so REST, MCP (the gate-drill-* plugin
commands), the CLI (`node deploy/gate-drill/drill.mjs run|last|list`) and voice are one path.

  GET  /gate-drill          the last full report: when, by whom, caught / missed per gate with what each said
  GET  /gate-drill/gates    the gates and what each plants
  POST /gate-drill/run      run it now. On the VPS host it runs here and answers with the report; from the console's
                            container the host runs it within a minute (the answer says so; GET /gate-drill has the report)
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request

ROOT = Path(__file__).resolve().parents[5]
CLI = ROOT / "deploy" / "gate-drill" / "drill.mjs"


def run(*args: str, timeout: int = 60, ok_codes: tuple[int, ...] = (0,)) -> dict[str, Any]:
    """One drill.mjs command → its JSON answer. A run with a miss exits 1 and is still an answer."""
    try:
        p = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "the gate drill took too long to answer") from None
    except OSError as e:
        raise HTTPException(503, f"the gate drill could not run: {str(e)[:200]}") from None
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        out = None
    if not isinstance(out, dict) or p.returncode not in ok_codes:
        raise HTTPException(400 if p.returncode == 2 else 502, str((out or {}).get("error") or p.stderr or p.stdout or "no output").strip()[-400:])
    return out


def on_host() -> bool:
    """Is this server on the VPS host itself (the drill's timer is installed here)? In the console's container it is not."""
    import os
    v = os.environ.get("AXF_GATE_DRILL_HOST")
    if v in ("0", "1"):
        return v == "1"
    return (Path(os.environ.get("AXF_SYSTEMD_DIR") or "/etc/systemd/system") / "axf-gate-drill.timer").exists()


def router_for(actor: Callable[[Request], str]) -> APIRouter:
    r = APIRouter()

    @r.get("/gate-drill")
    def gate_drill_last() -> dict[str, Any]:
        """The last full gate drill: { ran, at, by, ageMin, total, caught, missed, ok, gates: [{ id, label, caught, detail }] }."""
        return run("last")

    @r.get("/gate-drill/gates")
    def gate_drill_gates() -> dict[str, Any]:
        """Every gate in the drill and what it plants."""
        return run("list")

    @r.post("/gate-drill/run")
    async def gate_drill_run(request: Request) -> dict[str, Any]:
        """Run the gate drill now ({gate?} = one gate only, a spot check). Sandbox only: the live store is never touched."""
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 — an empty body is an empty request
            body = {}
        body = body if isinstance(body, dict) else {}
        name = actor(request)
        by = f"console:{name}" if name else str(body.get("by") or "api")[:80]
        gate = str(body.get("gate") or "")[:80]
        if not on_host():
            return {**run("request", "--by", by), "ran": False}
        return {**run("run", *(["--gate", gate] if gate else []), "--notify", "--by", by, timeout=900, ok_codes=(0, 1)), "ran": True}

    return r
