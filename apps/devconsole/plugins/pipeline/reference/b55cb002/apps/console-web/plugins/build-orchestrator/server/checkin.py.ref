"""The overnight check-in (claude-loop@1) on the console: its settings and its switch, without the UI.

A headless Claude session checks the pipeline every 30 minutes and repairs what it can (deploy/claude-loop). Its
settings have one true source, the check-in's own settings file, owned by deploy/claude-loop/loop.mjs
(settings-sources@1: checkin.*). Every route runs that same CLI, so REST, MCP (the check-in-* plugin commands), the
CLI (`node deploy/claude-loop/loop.mjs get|set|on|off|run`) and voice are one path.

  GET  /check-in              settings (checkinOn, everyMin, claudeModel, claudeAccount, timeLimitMin), the timer, the live session,
                              the last runs
  PUT  /check-in/settings     {checkinOn?, everyMin? (5-720), claudeModel? (opus|fable), claudeAccount?, timeLimitMin? (5-120)}
  POST /check-in/on           the switch on
  POST /check-in/off          the switch off (the timer keeps ticking; a run does nothing)
  POST /check-in/run          one check-in now, whatever the switch says (from the console's container the host
                              starts it within a minute)

A value the check-in refuses is a 400 with its words. The check-in never queues or starts a build: none of these
routes can ask it to.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request

ROOT = Path(__file__).resolve().parents[5]
CLI = ROOT / "deploy" / "claude-loop" / "loop.mjs"
KEYS = ("checkinOn", "everyMin", "claudeModel", "claudeAccount", "timeLimitMin")


def run(*args: str, timeout: int = 60) -> dict[str, Any]:
    """One loop.mjs command → its answer. A refusal (exit 2, code invalid) is a 400 with its words."""
    try:
        p = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "the check-in took too long to answer") from None
    except OSError as e:
        raise HTTPException(503, f"the check-in's CLI could not run: {str(e)[:200]}") from None
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        out = None
    if not isinstance(out, dict):
        raise HTTPException(502, (p.stderr or p.stdout or "no output").strip()[-400:])
    if not out.get("ok"):
        raise HTTPException(400 if out.get("code") in ("invalid", "usage") else 502, str(out.get("error") or "refused")[:400])
    return out


def _text(v: Any) -> str:
    return ("on" if v else "off") if isinstance(v, bool) else str(v)


def router_for(actor: Callable[[Request], str]) -> APIRouter:
    r = APIRouter()

    def who(request: Request, body: dict[str, Any]) -> str:
        name = actor(request)
        return f"console:{name}" if name else str(body.get("by") or "api")[:80]

    async def body_of(request: Request) -> dict[str, Any]:
        try:
            b = await request.json()
        except Exception:  # noqa: BLE001 — an empty body is an empty request
            return {}
        return b if isinstance(b, dict) and len(b) <= 20 else {}

    @r.get("/check-in")
    def check_in() -> dict[str, Any]:
        """claude-loop-status@1: the settings, the timer, the live session and the last runs."""
        return run("status")

    @r.put("/check-in/settings")
    async def check_in_settings(request: Request) -> dict[str, Any]:
        """Save a patch of the check-in's settings. Unknown keys and bad values are refused (400), nothing is saved."""
        body = await body_of(request)
        patch = {k: body[k] for k in KEYS if k in body}
        unknown = [k for k in body if k not in KEYS and k not in ("by", "source", "why")]
        if unknown:
            raise HTTPException(400, f"unknown setting {unknown[0]!r} (the check-in's settings: {', '.join(KEYS)})")
        if not patch:
            raise HTTPException(400, f"give at least one of {', '.join(KEYS)}")
        return run("set", *[f"{k}={_text(v)}" for k, v in patch.items()], "--by", who(request, body))

    @r.post("/check-in/on")
    async def check_in_on(request: Request) -> dict[str, Any]:
        return run("on", "--by", who(request, await body_of(request)))

    @r.post("/check-in/off")
    async def check_in_off(request: Request) -> dict[str, Any]:
        return run("off", "--by", who(request, await body_of(request)))

    @r.post("/check-in/run")
    async def check_in_run(request: Request) -> dict[str, Any]:
        """One check-in now. It checks and repairs; it never queues or starts a build."""
        return run("run", "--by", who(request, await body_of(request)), timeout=320)

    return r
