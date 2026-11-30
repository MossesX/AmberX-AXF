"""The expected-state console routes (expected-state@1, server/expected_state.py) against a scratch folder.

  python3 apps/console-web/plugins/build-orchestrator/server/test_expected_state.py

Reads answer with the seed before a file exists. One build ID (Nov 30 2026): there is no allowed list, so `check` answers
from the builds store (a build with an ID that is not complete, and its sessions, may run) and the list routes (allow,
disallow, launch, finish) answer 410 with the reason. store / reset go through the real CLI and land in the history with
who, why and the request word for word; a change without a reason is a 400, reset without confirm a 409.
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
    observed = tmp / "observed.json"
    observed.write_text('{"sessions": [], "processes": [], "storeCount": 3, "builds": [{"id": "open-build", "status": "building", "pr": "#77"}, {"id": "done-build", "status": "landed"}]}')
    os.environ.update({"AXF_EXPECTED_STATE_DIR": str(tmp), "AXF_EXPECTED_STATE_COUNT": "1500", "AXF_EXPECTED_STATE_OBSERVED": str(observed), "TMUX": ""})
    os.environ.pop("AXF_SESSION", None)
    spec = importlib.util.spec_from_file_location("orch_expected_state", HERE / "expected_state.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    who = {"name": ""}
    router = mod.router_for(lambda request: who["name"])
    route = {(next(iter(r.methods)), r.path): r.endpoint for r in router.routes}
    run = asyncio.run

    # One build ID (Nov 30 2026): no hand-kept allowed list. `check` answers from the builds store; the list routes are 410
    st = route[("GET", "/expected-state")]()
    check(st["seeded"] is False and st["summary"]["builds"] == [] and st["summary"]["sessions"] == [] and st["summary"]["store"]["expectedBuilds"] > 0, "before a file exists the answer is the seed: no list, only the store reference")
    yes = route[("GET", "/expected-state/check")](kind="session", name="axf-pipeline-autofixer-run--rhonda")
    check(yes["allowed"] is True and "never touched" in yes["reason"], "the autofixer's session may always run")
    check(route[("GET", "/expected-state/check")](kind="session", name="axf-open-build--gina")["allowed"] is True, "a session of an open build may run")
    check(route[("GET", "/expected-state/check")](kind="session", name="axf-lander-fix-pr77-1--lenny")["build"] == "open-build", "the lander's fix session belongs to the build with that PR")
    no = route[("GET", "/expected-state/check")](kind="build", name="done-build")
    check(no["allowed"] is False and "landed" in no["reason"], "a finished build may not run, with the reason")
    no = route[("GET", "/expected-state/check")](kind="session", name="axf-nobody--x")
    check(no["allowed"] is False and 'no build has the ID "nobody"' in no["reason"], "a session that belongs to no build may not run")
    refused(lambda: route[("GET", "/expected-state/check")](kind="cron", name="x"), 400, "check needs a known kind")

    for path, body in (("/expected-state/launch", {"build": "my-build", "why": "Brett queued it", "by": "axf-my-build--gina"}), ("/expected-state/allow", {"kind": "session", "match": "axf-manual", "why": "a look around"}),
                       ("/expected-state/disallow", {"kind": "build", "match": "autofix-*", "why": "stop the autofixer"}), ("/expected-state/finish", {"build": "my-build", "why": "landed"})):
        try:
            run(route[("POST", path)](Req(body, path=f"/api/plugins/build-orchestrator{path}")))
            check(False, f"{path} is retired")
        except HTTPException as e:
            check(e.status_code == 410 and "allowed lists were removed" in str(e.detail), f"{path} is retired: 410 with the reason")
    refused(lambda: run(route[("PUT", "/expected-state/store")](Req({"expectedBuilds": 5}, method="PUT"))), 400, "a change without a reason is refused")
    refused(lambda: run(route[("POST", "/expected-state/reset")](Req({"why": "back"}))), 409, "reset without confirm")

    who["name"] = "brett"
    out = run(route[("PUT", "/expected-state/store")](Req({"sync": True, "tolerance": 30, "why": "counted", "by": "someone-else"}, method="PUT", path="/api/plugins/build-orchestrator/expected-state/store")))
    check(out["state"]["store"]["expectedBuilds"] == 1500 and out["state"]["store"]["tolerance"] == 30 and out["entry"]["by"] == "console:brett", "store sync counts the live store; Brett's own click is recorded as console:brett, whatever the body says")
    check(out["entry"]["said"].startswith("PUT /api/plugins/build-orchestrator/expected-state/store {") and '"why": "counted"' in out["entry"]["said"], "the request is kept word for word")
    who["name"] = ""

    hist = route[("GET", "/expected-state/history")](limit=10)["history"]
    check([h["op"] for h in hist] == ["store", "seed"] and all(h["why"] and h["by"] and h["at"] for h in hist), "history: every change, newest first, with who, when and why")
    out = run(route[("POST", "/expected-state/reset")](Req({"why": "the seed again", "confirm": True})))
    check(out["summary"]["sessions"] == [] and out["summary"]["builds"] == [] and out["entry"]["op"] == "reset", "reset puts the seed back")

    # the watchdog (expected-state-watchdog@1): settings, log, restore through the same CLI
    st = route[("GET", "/expected-state/watchdog")]()
    check(st["settings"]["enabled"] is True and st["settings"]["dryRun"] is True and st["settings"]["intervalMin"] == 20, "the watchdog starts on, in dry run, every 20 minutes")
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
    # health@1 `expected-state-store`: an unreadable builds store is never a silent pass
    ok = mod.store_probe({"last": {"at": "2026-11-30T12:00:00.000Z", "storeUnreadableSince": "", "counts": {"builds": 1201, "open": 12}}})
    check(ok["status"] == "ok" and "1201 builds, 12 open" in ok["summary"], "store health: green when the last pass read the store")
    bad = mod.store_probe({"last": {"at": "2026-11-30T12:20:00.000Z", "storeUnreadableSince": "2026-11-30T12:00:00.000Z", "storeError": "connect ECONNREFUSED axf-data"}})
    check(bad["status"] == "error" and "since 2026-11-30T12:00:00.000Z" in bad["summary"] and "ECONNREFUSED" in bad["details"][0] and "NOT stopped" in bad["details"][2], "store health: red while the watchdog can't read the store, with since when and the error")
    check(mod.store_probe({"last": None})["status"] == "ok", "store health: before the first pass it says so")
    print(f"expected-state api: {n} checks passed")


if __name__ == "__main__":
    main()
