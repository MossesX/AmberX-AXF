"""Plan Studio 2.0: one build from a selection (server part).

  POST selection/preview   what the build would be: {planId, itemIds: [...] | whole: true, title?, said?, force?}
  POST selection/build     create it:               {planId, itemIds: [...] | whole: true, title?, said, force?}

Both run the plugin's selection CLI by its fixed contract and return its JSON ({ok, buildId, title, sources}):

  node selection-build.mjs preview|create --plan <planId> (--items a,b,c | --whole) [--title ...] --said ... [--force] --json

The CLI is called as an argv list, never through a shell. A body that is not right answers 422 and names the field
(the message, and the X-Field header); the CLI's own refusal (exit 2 with {ok: false, error, field}) answers 422 with
its error; anything else (it could not run, another exit code, output that is not its JSON) answers 502.

Auth is the same as Send to build (POST build): the console token on the mount, the caller's name from the request.
AXF_PLAN_SELECTION_CLI points at another CLI file (the tests use a fake one).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from . import APPROVER_KEYS, ROOT, _body

CLI = Path(__file__).resolve().parent.parent / "selection-build.mjs"
CLI_ENV = "AXF_PLAN_SELECTION_CLI"
TIMEOUT = 120
MAX_ITEMS = 500
MAX_TITLE = 200
MAX_SAID = 8000
ID_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.:\-]{0,119}$")  # one argv word: no comma (the list separator), no leading dash


def _refuse(field: str, why: str) -> HTTPException:
    return HTTPException(422, why, headers={"X-Field": field})


def _text(body: dict[str, Any], field: str, limit: int, required: bool) -> str:
    v = body.get(field)
    if v is None or v == "":
        if required:
            raise _refuse(field, f"{field} is required")
        return ""
    if not isinstance(v, str):
        raise _refuse(field, f"{field} must be text")
    v = v.strip()
    if required and not v:
        raise _refuse(field, f"{field} is required")
    if len(v) > limit:
        raise _refuse(field, f"{field} is too long (at most {limit} characters)")
    return v


def cli_args(mode: str, body: dict[str, Any]) -> list[str]:
    """The CLI's arguments for a body, or a 422 naming the field that is wrong. `mode` is preview or create."""
    plan = body.get("planId")
    if not isinstance(plan, str) or not plan.strip():
        raise _refuse("planId", "planId is required")
    plan = plan.strip()
    if not ID_RE.match(plan):
        raise _refuse("planId", "planId is not an item id")
    whole = body.get("whole", False)
    if not isinstance(whole, bool):
        raise _refuse("whole", "whole must be true or false")
    force = body.get("force", False)
    if not isinstance(force, bool):
        raise _refuse("force", "force must be true or false")
    args = [mode, "--plan", plan]
    if whole:
        args.append("--whole")
    else:
        ids = body.get("itemIds")
        if ids is None or ids == []:
            raise _refuse("itemIds", "itemIds is required: select at least one item, or send whole: true")
        if not isinstance(ids, list):
            raise _refuse("itemIds", "itemIds must be a list of item ids")
        if len(ids) > MAX_ITEMS:
            raise _refuse("itemIds", f"itemIds is too long (at most {MAX_ITEMS} items)")
        seen: list[str] = []
        for i in ids:
            if not isinstance(i, str) or not ID_RE.match(i.strip()):
                raise _refuse("itemIds", "itemIds must be a list of item ids")
            if i.strip() not in seen:
                seen.append(i.strip())
        args += ["--items", ",".join(seen)]
    title = _text(body, "title", MAX_TITLE, False)
    if title:
        args += ["--title", title]
    said = _text(body, "said", MAX_SAID, mode == "create")
    if said:
        args += ["--said", said]
    if force:
        args.append("--force")
    return [*args, "--json"]


def _last_json(out: str) -> dict[str, Any] | None:
    for text in (out.strip(), (out.strip().splitlines() or [""])[-1]):
        try:
            r = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(r, dict):
            return r
    return None


def run_cli(args: list[str]) -> dict[str, Any]:
    """Run the selection CLI and return its JSON; its refusal (exit 2) is a 422, any other failure a 502."""
    cli = os.environ.get(CLI_ENV) or str(CLI)
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    try:
        proc = subprocess.run(["node", cli, *args], cwd=ROOT, capture_output=True, text=True, timeout=TIMEOUT, env=env, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise HTTPException(502, f"The selection build could not run: {str(e)[:200]}") from None
    res = _last_json(proc.stdout)
    if proc.returncode == 2 and res is not None and res.get("ok") is False:
        field = re.sub(r"[^A-Za-z0-9_.\-]", "", str(res.get("field") or ""))[:60]
        raise HTTPException(422, str(res.get("error") or "The selection was refused")[:600], headers={"X-Field": field} if field else None)
    if proc.returncode != 0 or res is None or res.get("ok") is not True:
        why = (res or {}).get("error") or proc.stderr.strip()[-300:] or proc.stdout.strip()[-300:] or "no output"
        raise HTTPException(502, f"The selection build failed (exit {proc.returncode}): {str(why)[:300]}")
    return res


async def selection_preview(request: Request) -> dict[str, Any]:
    """Preview the one build a selection would make: {planId, itemIds: [...] or whole: true, title, said, force}.
    Nothing is created. Answers {ok, buildId, title, sources}."""
    return run_cli(cli_args("preview", await _body(request)))


async def selection_build(request: Request) -> dict[str, Any]:
    """Create one build from a selection of a plan: {planId, itemIds: [...] or whole: true, title, said, force}.
    `said` (what was asked for, in the asker's words) is required. Answers {ok, buildId, title, sources}."""
    return run_cli(cli_args("create", await _body(request)))


def register(router: APIRouter) -> None:
    """Add both routes to the plugin's own router (so they are listed with its other routes)."""
    router.post("/selection/preview")(selection_preview)
    router.post("/selection/build")(selection_build)
