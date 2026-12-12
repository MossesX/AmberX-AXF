"""Server part of the Passes plugin (the Passes dialog). Mounted at /api/plugins/passes-dialog/.

  GET  rules                      approval-rules@1: axHub's match-pattern rules, live, with the console's draft over them
  POST rules/stage {op, …}        stage one edit (add, edit, remove, move, toggle, set, clear-own, discard, saved).
                                  It lands in the draft and changes nothing on axHub: only Brett saves, from his own
                                  signed-in browser straight to axHub (web/state.ts → saveRules).
  GET  veto-passes                the console's veto passes (control-pass@1): every scope, what is on, what waits
  POST veto-passes/grant {scope, minutes, reason}   start one. Brett's own signed-in session starts it; any other
                                  caller (a session, MCP, the CLI, voice) only files a request that waits for him.
  POST veto-passes/revoke {scope} end one now

Veto passes are the control@1 runner's (the capability `control@1`, provided by Token control); this plugin never
names another plugin's folder. axHub's own timed passes are read and changed in the browser through the console's
hub-pages relay, which takes only Brett's browser, never the console token.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

import plugin_services
import wall

router = APIRouter()
PLUGIN_DIR = Path(__file__).resolve().parents[1]
RULES_CLI = PLUGIN_DIR / "rules.mjs"
ROOT = Path(__file__).resolve().parents[4]
MAX_BODY = 64_000
RULE_OPS = ("add", "edit", "remove", "move", "toggle", "set", "clear-own", "discard", "saved")
STATUS = {"invalid": 400, "forbidden": 403, "denied": 403, "not_found": 404, "unavailable": 503, "failed": 500}
NO_RUNNER = "Veto passes need the control@1 runner (Token control). It is off or not installed."


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        return {}
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        return {}
    body = body if isinstance(body, dict) else {}
    # plugin-commands sends {input: {...}, by, reason}; the dialog sends the fields themselves
    if isinstance(body.get("input"), dict):
        body = {**body["input"], **{k: body[k] for k in ("by", "reason") if body.get(k)}}
    return body


def _node(cli: Path, args: list[str], timeout: int = 60) -> dict[str, Any]:
    try:
        p = subprocess.run(["node", str(cli), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "code": "unavailable", "message": f"the approval rules could not be read: {str(e)[:200]}"}
    lines = p.stdout.strip().splitlines()
    try:
        r = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        r = None
    if not isinstance(r, dict):
        return {"ok": False, "code": "invalid" if p.returncode == 2 else "failed", "message": (p.stderr or p.stdout).strip()[-400:] or "no answer"}
    return r


def owner(request: Request) -> bool:
    """Brett's own signed-in browser session: never the console token, which sessions, MCP and voice hold."""
    ctl = plugin_services.get("control@1")
    if ctl is not None:
        try:
            return ctl.owner(request) is not None
        except Exception:  # noqa: BLE001
            pass
    user = getattr(request.state, "axf_user", None)
    if user is not None and getattr(user, "via", "") == "session" and getattr(user, "admin", False):
        return True
    session = wall.wall_caller(request.headers)
    return bool(session is not None and session.admin and session.via == "session" and wall.same_origin(request))


def _who(request: Request, body: dict[str, Any]) -> str:
    user = getattr(request.state, "axf_user", None)
    return str(body.get("by") or getattr(user, "name", "") or getattr(user, "email", "") or "console")[:60]


def _rules_answer(r: dict[str, Any], request: Request) -> JSONResponse:
    if r.get("ok"):
        r["canSave"] = owner(request)
    return JSONResponse(r, status_code=200 if r.get("ok") else STATUS.get(str(r.get("code")), 500))


@router.get("/rules")
async def rules_get(request: Request) -> JSONResponse:
    """Approval rules (approval-rules@1): each axHub service's ordered match-pattern rules (match, decision, hold),
    which are off, what each rule decides now, the staged draft, and whether this caller may save (Brett only)."""
    return _rules_answer(await run_in_threadpool(_node, RULES_CLI, ["status"]), request)


@router.post("/rules/stage")
async def rules_stage(request: Request) -> JSONResponse:
    """Stage one edit to the approval rules: {op: add|edit|remove|move|toggle|set|clear-own|discard|saved, service,
    index (0-based), to, rule {match, policy, vetoSeconds}, rules, clearOwn, on}. It lands in a draft and changes
    nothing on axHub: only Brett saves it, from his own signed-in browser."""
    body = await _body(request)
    if body.get("op") not in RULE_OPS:
        return _rules_answer({"ok": False, "code": "invalid", "message": f"say what to do: op is one of {', '.join(RULE_OPS)}"}, request)
    op = {k: body[k] for k in ("op", "service", "index", "to", "rule", "rules", "clearOwn", "on") if k in body}
    return _rules_answer(await run_in_threadpool(_node, RULES_CLI, ["stage", "--op", json.dumps(op), "--by", _who(request, body)]), request)


def _control() -> Any:
    return plugin_services.get("control@1")


def _pass_answer(r: Any) -> JSONResponse:
    if not isinstance(r, dict):
        return JSONResponse({"ok": False, "code": "failed", "message": "the pass runner gave no answer"}, status_code=500)
    if r.get("ok") and (r.get("approval") or {}).get("required"):
        return JSONResponse(r, status_code=202)
    return JSONResponse(r, status_code=200 if r.get("ok") else STATUS.get(str(r.get("code")), 500))


def _scope(b: dict[str, Any]) -> str:
    s = str(b.get("scope") or "all").strip()[:80]
    return {"everything": "all", "theme": "tokens.theme", "style": "tokens.style", "layout": "tokens.layout", "tokens": "tokens.*"}.get(s.lower(), s)


@router.get("/veto-passes")
async def veto_passes(request: Request) -> JSONResponse:
    """The console's veto passes (control-pass@1): every scope with the pass on now (time left, who approved it, how
    many changes ran under it) and any request waiting for Brett, the recent passes and the longest pass allowed."""
    ctl = _control()
    if ctl is None:
        return JSONResponse({"ok": False, "code": "unavailable", "message": NO_RUNNER}, status_code=503)
    r = await run_in_threadpool(ctl.run, {"op": "list", "target": "pass.scopes"}, ["*"], "passes")
    return _pass_answer(r)


@router.post("/veto-passes/grant")
async def veto_pass_grant(request: Request) -> JSONResponse:
    """Start a veto pass {scope (default all), minutes, reason}. From Brett's own signed-in browser it starts at once;
    from anyone else (the console token: sessions, MCP, the CLI, voice) it is a request that waits for his approval."""
    ctl = _control()
    if ctl is None:
        return JSONResponse({"ok": False, "code": "unavailable", "message": NO_RUNNER}, status_code=503)
    b = await _body(request)
    inp: dict[str, Any] = {}
    if b.get("minutes") is not None:
        inp["minutes"] = b["minutes"]
    reason = str(b.get("reason") or "").strip()[:300]
    if reason:
        inp["reason"] = reason
    return _pass_answer(await run_in_threadpool(ctl.owner_pass, request, "grant", _scope(b), inp, reason))


@router.post("/veto-passes/revoke")
async def veto_pass_revoke(request: Request) -> JSONResponse:
    """End the veto pass of a scope now {scope (default all)}; a waiting request for it is dropped too."""
    ctl = _control()
    if ctl is None:
        return JSONResponse({"ok": False, "code": "unavailable", "message": NO_RUNNER}, status_code=503)
    b = await _body(request)
    return _pass_answer(await run_in_threadpool(ctl.owner_pass, request, "revoke", _scope(b), {}, str(b.get("reason") or "")[:300]))
