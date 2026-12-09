"""Model triage settings (rule 36), server part. Mounted at /api/plugins/model-triage-settings/.

    GET  /settings                  { mode: automatic | manual, picks, line, gate: { enabled, defaults, rules, fields }, groups, canChange }
    POST /settings  { mode }        set the mode (Brett's own signed-in click only: 403 otherwise); the pins follow at once
    GET  /tree                      the config screen's tree: open builds (step counts, picks) and the gate's rule groups
    GET  /build/{build}             one build's steps: Brett's pick, the gate's model, rule and why, what it runs on
    POST /pick      { build, step, model: opus | fable | auto }   record or take back Brett's pick (his own click only);
                                    manual mode: pinned on the step at once, so the gate keeps it
    POST /rule      { id, enabled?, model? }   one edit to a gate rule, checked by the gate (model-triage@1)

Every route is a thin call into the plugin's triage.mjs (the one implementation; the CLI answers alike). The console
token alone (sessions, MCP, voice) reads everything and may edit rules; the mode and the picks are Brett's.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

router = APIRouter()
HERE = Path(__file__).resolve().parent
CLI = HERE.parent / "triage.mjs"
ROOT = HERE.parents[3]
MAX_BODY = 16_384
STATUS = {"invalid": 400, "not_found": 404, "denied": 403, "failed": 503, "unavailable": 503}
OWNER_ONLY = "The model triage mode and the per-step picks are Brett's own click in the console (Builds → Model triage), signed in as himself."


def _run(args: list[str], timeout: int = 120) -> dict[str, Any]:
    try:
        p = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout, env=os.environ.copy())
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "code": "unavailable", "message": f"the model triage settings could not be read: {str(e)[:200]}"}
    lines = p.stdout.strip().splitlines()
    try:
        r = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        r = None
    if not isinstance(r, dict):
        return {"ok": False, "code": "invalid" if p.returncode == 2 else "failed", "message": (p.stderr or p.stdout).strip()[-400:] or "no answer"}
    return r


def _answer(r: dict[str, Any]) -> JSONResponse:
    return JSONResponse(r, status_code=200 if r.get("ok") else STATUS.get(str(r.get("code")), 500))


def _owner(request: Request) -> bool:
    """Brett's own signed-in session (not the console token, which sessions, MCP and voice use)."""
    user = getattr(request.state, "axf_user", None)
    return bool(user is not None and getattr(user, "admin", False))


def _who(request: Request) -> str:
    u = getattr(request.state, "axf_user", None)
    name = getattr(u, "name", None) or (u.get("name") if isinstance(u, dict) else None)
    return f"console:{str(name)[:40]}" if name and name != "console-token" else "console"


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        return {}
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        return {}
    body = body if isinstance(body, dict) else {}
    # plugin-commands sends {input: {...}, by, reason}; a page sends the fields themselves
    if isinstance(body.get("input"), dict):
        body = {**body["input"], **{k: v for k, v in body.items() if k in ("by", "reason")}}
    return body


def _denied() -> JSONResponse:
    return _answer({"ok": False, "code": "denied", "message": OWNER_ONLY})


def _s(v: Any, n: int = 120) -> str:
    return v[:n] if isinstance(v, str) else ""


@router.get("/settings")
async def settings_get(request: Request) -> JSONResponse:
    """The mode (automatic: the gate decides; manual: Brett's pick per step stands), the picks and the gate's rules."""
    r = await run_in_threadpool(_run, ["status"])
    if r.get("ok"):
        r["canChange"] = _owner(request)
    return _answer(r)


@router.post("/settings")
async def settings_set(request: Request) -> JSONResponse:
    """Set the mode: {mode: automatic | manual}. Brett's own signed-in click only. The pins follow at once."""
    if not _owner(request):
        return _denied()
    body = await _body(request)
    mode = _s(body.get("mode"), 20)
    if mode not in ("automatic", "manual"):
        return _answer({"ok": False, "code": "invalid", "message": "mode is automatic or manual"})
    return _answer(await run_in_threadpool(_run, ["mode", mode, "--by", _who(request)]))


@router.get("/tree")
async def tree() -> JSONResponse:
    """The open builds (newest change first, with their step counts and picks) and the gate's rules in groups."""
    return _answer(await run_in_threadpool(_run, ["tree"]))


@router.get("/build/{build}")
async def build(build: str) -> JSONResponse:
    """One build's steps with Brett's pick, the gate's model, rule and why, and what each runs on next."""
    return _answer(await run_in_threadpool(_run, ["build", build[:120]]))


@router.post("/pick")
async def pick(request: Request) -> JSONResponse:
    """Brett's pick for one step: {build, step, model: opus | fable | auto}. His own signed-in click only."""
    if not _owner(request):
        return _denied()
    body = await _body(request)
    b, s, m = _s(body.get("build")), _s(body.get("step")), _s(body.get("model"), 40)
    if not b or not s or not m:
        return _answer({"ok": False, "code": "invalid", "message": "send build, step and model (opus, fable or auto)"})
    return _answer(await run_in_threadpool(_run, ["pick", b, s, m, "--by", _who(request)]))


@router.post("/rule")
async def rule(request: Request) -> JSONResponse:
    """One edit to a gate rule: {id, enabled?, model?: opus | fable}. Checked by the gate; logged with who."""
    body = await _body(request)
    rid = _s(body.get("id"), 60)
    args = ["rule", rid]
    if isinstance(body.get("enabled"), bool):
        args += ["--enabled", "on" if body["enabled"] else "off"]
    if isinstance(body.get("model"), str):
        args += ["--model", body["model"][:20]]
    if not rid or len(args) == 2:
        return _answer({"ok": False, "code": "invalid", "message": "send id and enabled or model"})
    by = _s(body.get("by"), 80) or _who(request)
    return _answer(await run_in_threadpool(_run, [*args, "--by", by]))
