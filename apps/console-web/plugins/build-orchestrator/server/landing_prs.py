"""A build's PRs as the lander sees them (landing-prs@1), read-only: why CI does or does not run on each.

A build over the size cap lands as several PRs. The lander lets CI run on a PR only when the record names the fix it
lands on (`onFix`: attempt and head) for the newest fix on main (deploy/lander/lander-core.mjs mayRunCi). A PR with no
onFix of its own waits for ever while the branch on GitHub looks fine (the X Gallery stall, Dec 5 2026). This route
shows that per PR, so the stall is visible from the console, MCP and voice instead of only in the lander's log.

The answer is worked out by `node framework/cli/landing-line.mjs status <build> --prs --json` (the same reader as the
CLI, the lander's own mayRunCi over the record), never by a second copy of the rule here.

Route (mounted at /api/plugins/build-orchestrator; plugin commands read it from this file):
  GET /landing/{build}/prs   { build, status, lastFix, fixOnMain, prs: [{ number, steps, head, state, onFix, onFixFrom, ciHeld }] }
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

ROOT = Path(__file__).resolve().parents[5]
CLI = ROOT / "framework" / "cli" / "landing-line.mjs"
_BUILD = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$")


def landing_prs_of(build: str, timeout: int = 60) -> tuple[int, dict[str, Any]]:
    """(exit code, answer) of the landing-line CLI for one build's PRs: 0 found, 3 no such build, anything else a failure."""
    try:
        p = subprocess.run(["node", str(CLI), "status", build, "--prs", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, {"ok": False, "error": f"landing-line could not run: {e}"}
    try:
        out = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
    except (ValueError, IndexError):
        out = {}
    if not isinstance(out, dict) or not out:
        out = {"ok": False, "error": (p.stderr or "landing-line gave no answer").strip()[:400]}
    return p.returncode, out


def router_for() -> APIRouter:
    r = APIRouter()

    @r.get("/landing/{build}/prs")
    def landing_prs(build: str) -> dict[str, Any]:
        """A build's PRs as the lander sees them: per PR its steps, head, state (open, merged, closed), the onFix it lands on (its own entry, else the build's), the last fix attempt and whether it is on main, and ciHeld: whether the lander holds CI on it and why (its mayRunCi answer read from the record). Say 'why does X Gallery's second PR get no CI'."""
        if not _BUILD.match(build or ""):
            raise HTTPException(400, f"{build!r} is not a build id")
        code, out = landing_prs_of(build)
        if code == 3:
            raise HTTPException(404, f"no build {build}")
        if code != 0 or out.get("ok") is not True:
            raise HTTPException(500, str(out.get("error") or "landing-line failed")[:400])
        return out

    return r
