"""The expected-state console routes (expected-state@1, server/expected_state.py) against a scratch folder.

  python3 apps/console-web/plugins/build-orchestrator/server/test_expected_state.py

Reads answer with the seed before a file exists; allow / launch / finish / store / reset go through the real CLI and
land in the history with who, why and the request word for word; a change without a reason is a 400, a protected
entry a 409, an unknown one a 404, reset without confirm a 409.
"""
from __future__ import annotations

import asyncio
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))

from fastapi import HTTPException  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


class Url:
    def __init__(self, path: str):
        self.path = path


class Req:
    def __init__(self, body: dict | None = None, method: str = "POST", path: str = "/api/plugins/build-orchestrator/expected-state"):
        self._body, self.method, self.url = body, method, Url(path)

    async def json(self):
        if self._body is None:
            raise ValueError("no body")
        return self._body


def refused(fn, status: int, name: str) -> None:
    try:
        fn()
        check(False, name)
    except HTTPException as e:
        check(e.status_code == status, f"{name} ({status})")


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="axf-expected-state-api-"))
    os.environ.update({"AXF_EXPECTED_STATE_DIR": str(tmp), "AXF_EXPECTED_STATE_COUNT": "1500", "TMUX": ""})
    os.environ.pop("AXF_SESSION", None)
    spec = importlib.util.spec_from_file_location("orch_expected_state", HERE / "expected_state.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    who = {"name": ""}
    router = mod.router_for(lambda request: who["name"])
    route = {(next(iter(r.methods)), r.path): r.endpoint for r in router.routes}
    run = asyncio.run

    st = route[("GET", "/expected-state")]()
    check(st["seeded"] is False and st["summary"]["builds"] == ["autofix-*"] and "session axf-pipeline-autofixer-*" in st["summary"]["protected"], "before a file exists the answer is the seed: only the Pipeline Autofixer")
    check(route[("GET", "/expected-state/check")](kind="session", name="axf-pipeline-autofixer-run--rhonda")["allowed"] is True, "the autofixer's session is allowed")
    no = route[("GET", "/expected-state/check")](kind="build", name="old-landing-build")
    check(no["allowed"] is False and "not on the expected-state list" in no["reason"], "any other build is not allowed, with the reason")
    refused(lambda: route[("GET", "/expected-state/check")](kind="cron", name="x"), 400, "check needs a known kind")

    out = run(route[("POST", "/expected-state/launch")](Req({"build": "my-build", "why": "Brett queued it", "by": "axf-my-build--gina", "source": "mcp"}, path="/api/plugins/build-orchestrator/expected-state/launch")))
    e = out["entry"]
    check(out["ok"] and e["by"] == "axf-my-build--gina" and e["source"] == "mcp" and e["rev"] == 2 and [a["match"] for a in e["added"]] == ["my-build", "axf-my-build--*"], "launch allows the build and its sessions in one change, by the caller's name")
    check(e["said"].startswith("POST /api/plugins/build-orchestrator/expected-state/launch {") and '"why": "Brett queued it"' in e["said"], "the request is kept word for word")

    who["name"] = "brett"
    out = run(route[("POST", "/expected-state/allow")](Req({"kind": "session", "match": "axf-manual", "until": "2h", "why": "a look around", "by": "someone-else"})))
    check(out["entry"]["by"] == "console:brett" and out["entry"]["added"][0]["until"], "Brett's own click is recorded as console:brett, whatever the body says")
    who["name"] = ""

    refused(lambda: run(route[("POST", "/expected-state/allow")](Req({"kind": "build", "match": "x"}))), 400, "a change without a reason is refused")
    refused(lambda: run(route[("POST", "/expected-state/disallow")](Req({"kind": "build", "match": "autofix-*", "why": "stop the autofixer"}))), 409, "the Pipeline Autofixer cannot be taken off")
    refused(lambda: run(route[("POST", "/expected-state/disallow")](Req({"kind": "build", "match": "never-added", "why": "tidy"}))), 404, "an entry that is not on the list")
    refused(lambda: run(route[("POST", "/expected-state/reset")](Req({"why": "back"}))), 409, "reset without confirm")

    out = run(route[("PUT", "/expected-state/store")](Req({"sync": True, "tolerance": 30, "why": "counted"}, method="PUT")))
    check(out["state"]["store"]["expectedBuilds"] == 1500 and out["state"]["store"]["tolerance"] == 30 and out["entry"]["by"] == "api", "store sync counts the live store")
    out = run(route[("POST", "/expected-state/finish")](Req({"build": "my-build", "why": "landed"})))
    check([r["match"] for r in out["entry"]["removed"]] == ["my-build", "axf-my-build--*"], "finish takes both off")

    hist = route[("GET", "/expected-state/history")](limit=10)["history"]
    check([h["op"] for h in hist] == ["disallow", "store", "allow", "allow", "seed"] and all(h["why"] and h["by"] and h["at"] for h in hist), "history: every change, newest first, with who, when and why")
    out = run(route[("POST", "/expected-state/reset")](Req({"why": "only the autofixer", "confirm": True})))
    check(out["summary"]["sessions"] == ["axf-pipeline-autofixer-*", "axf-autofix-*"] and [r["match"] for r in out["entry"]["removed"]] == ["axf-manual"], "reset puts the seed back and says what it dropped")

    # the watchdog (expected-state-watchdog@1): settings, log, restore through the same CLI
    st = route[("GET", "/expected-state/watchdog")]()
    check(st["settings"]["enabled"] is True and st["settings"]["dryRun"] is True and st["settings"]["intervalMin"] == 5, "the watchdog starts on, in dry run, every 5 minutes")
    out = run(route[("PUT", "/expected-state/watchdog/settings")](Req({"intervalMin": 10, "dryRun": False, "why": "enforce now"}, method="PUT")))
    check(out["settings"]["intervalMin"] == 10 and out["settings"]["dryRun"] is False, "settings change interval and dry run")
    refused(lambda: run(route[("PUT", "/expected-state/watchdog/settings")](Req({"intervalMin": 30, "why": "too slow"}, method="PUT"))), 400, "an interval outside 5-20 is refused")
    refused(lambda: run(route[("PUT", "/expected-state/watchdog/settings")](Req({"notify": False}, method="PUT"))), 400, "a settings change without a reason is refused")
    log = route[("GET", "/expected-state/watchdog/log")](limit=5)["log"]
    check(log and log[0]["after"]["intervalMin"] == 10 and log[0]["why"] == "enforce now", "the watchdog log keeps every settings change with why")
    refused(lambda: run(route[("POST", "/expected-state/watchdog/restore")](Req({"build": "never-parked", "why": "bring it back"}))), 404, "restore of a build that is not parked")
    # root cause (expected-state-cause@1): the blocks and clearing one
    check(route[("GET", "/expected-state/watchdog/blocks")]()["blocks"] == [], "no launcher is blocked before the watchdog stopped anything")
    refused(lambda: run(route[("POST", "/expected-state/watchdog/clear")](Req({"what": "cron"}))), 400, "a clear without a reason is refused")
    refused(lambda: run(route[("POST", "/expected-state/watchdog/clear")](Req({"what": "cron", "why": "fix landed"}))), 404, "a clear with no open block to match")
    # the guard (expected-state-guard@1): read-only from the console
    g = route[("GET", "/expected-state/guard")]()
    check(g["state"] is None and g["outbox"] == 0, "the guard before its first run: no state, nothing held")
    check(route[("GET", "/expected-state/guard/log")](limit=5)["log"] == [], "the guard log is empty before its first run")
    s2 = run(route[("PUT", "/expected-state/watchdog/settings")](Req({"diskPct": 90, "cleanup": False, "why": "watch only"})))["settings"]
    check(s2["diskPct"] == 90 and s2["cleanup"] is False and s2["serverWatch"] is True, "the server watch settings go through the same route")
    print(f"expected-state api: {n} checks passed")


if __name__ == "__main__":
    main()
