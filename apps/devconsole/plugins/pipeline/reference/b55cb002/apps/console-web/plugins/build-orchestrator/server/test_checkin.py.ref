"""The overnight check-in's console routes (claude-loop@1, server/checkin.py) against scratch folders.

  python3 apps/console-web/plugins/build-orchestrator/server/test_checkin.py

Every route runs the real CLI (deploy/claude-loop/loop.mjs), so this is the same path as MCP (the check-in-* plugin
commands), the CLI and voice: status, a settings patch (validated, saved with who), on / off, and run now (from the
console a request the host picks up). A bad value or an unknown key is a 400 and saves nothing. Every route has its
plugin command, and none of them can queue or start a build.
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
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


class Req:
    def __init__(self, body: dict | None = None):
        self._body = body

    async def json(self):
        if self._body is None:
            raise ValueError("no body")
        return self._body


def refused(fn, status: int, name: str) -> str:
    try:
        fn()
    except HTTPException as e:
        check(e.status_code == status, f"{name} ({status})")
        return str(e.detail)
    check(False, name)
    return ""


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="axf-checkin-api-"))
    os.environ.update({"AXF_LOOP_DATA": str(tmp / "data"), "AXF_LOOP_SHARED": str(tmp / "shared"), "AXF_LOOP_HOST": "0", "AXF_SYSTEMD_DIR": str(tmp / "systemd")})
    spec = importlib.util.spec_from_file_location("orch_checkin", HERE / "checkin.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    who = {"name": ""}
    router = mod.router_for(lambda request: who["name"])
    route = {(next(iter(r.methods)), r.path): r.endpoint for r in router.routes}
    run = asyncio.run
    settings_file = tmp / "shared" / "settings.json"

    st = route[("GET", "/check-in")]()
    check(st["settings"] == {"checkinOn": True, "everyMin": 30, "claudeModel": "opus", "claudeAccount": "", "timeLimitMin": 25}, "status answers the defaults before anything is saved")
    check(st["owner"] == "deploy/claude-loop/loop.mjs" and st["host"] is False and set(st["labels"]) == set(mod.KEYS), "status names the one true source and labels every setting")

    who["name"] = "Brett"
    r = run(route[("PUT", "/check-in/settings")](Req({"everyMin": 60, "claudeModel": "fable", "claudeAccount": "worker2"})))
    check(r["changed"] == ["everyMin", "claudeModel", "claudeAccount"] and r["settings"]["everyMin"] == 60, "a settings patch is saved")
    doc = json.loads(settings_file.read_text())
    check(doc["claudeModel"] == "fable" and doc["claudeAccount"] == "worker2" and doc["updatedBy"] == "console:Brett", "it lands in the one settings file, with who changed it")
    who["name"] = ""
    r = run(route[("PUT", "/check-in/settings")](Req({"timeLimitMin": 40, "by": "voice"})))
    check(json.loads(settings_file.read_text())["updatedBy"] == "voice" and r["settings"]["timeLimitMin"] == 40, "a caller that is not Brett's click is named as it says")

    before = settings_file.read_text()
    msg = refused(lambda: run(route[("PUT", "/check-in/settings")](Req({"claudeModel": "sonnet"}))), 400, "a model other than opus or fable is refused")
    check("opus or fable" in msg, "the refusal says why")
    refused(lambda: run(route[("PUT", "/check-in/settings")](Req({"everyMin": 1}))), 400, "an interval under 5 minutes is refused")
    refused(lambda: run(route[("PUT", "/check-in/settings")](Req({"everyMin": 90, "claudeModel": "haiku"}))), 400, "one bad value refuses the whole patch")
    refused(lambda: run(route[("PUT", "/check-in/settings")](Req({"queue": "some-build"}))), 400, "an unknown key is refused")
    refused(lambda: run(route[("PUT", "/check-in/settings")](Req({}))), 400, "an empty patch is refused")
    check(settings_file.read_text() == before, "a refused patch saved nothing")

    r = run(route[("POST", "/check-in/off")](Req(None)))
    check(r["settings"]["checkinOn"] is False and r["changed"] == ["checkinOn"], "off turns the switch off")
    check(route[("GET", "/check-in")]()["settings"]["checkinOn"] is False, "status reads it back")
    r = run(route[("POST", "/check-in/on")](Req({})))
    check(r["settings"]["checkinOn"] is True, "on turns it back on")

    r = run(route[("POST", "/check-in/run")](Req({"by": "mcp"})))
    req = json.loads((tmp / "shared" / "run-request.json").read_text())
    check(r["requested"] is True and req["by"] == "mcp", "run now from the console leaves a request for the host")

    # parity: every route is a plugin command (MCP and voice read the same list), and none can queue or start a build
    plugin = json.loads((HERE.parent / "plugin.json").read_text())
    cmds = {c["route"]: c for c in plugin["commands"]["items"] if c["id"].startswith("check-in-")}
    routes = {f"{m} {p}" for (m, p) in route}
    check(set(cmds) == routes and len(routes) == 5, f"every check-in route has its plugin command ({sorted(routes)})")
    check(cmds["GET /check-in"].get("readOnly") is True and all("Say '" in c["description"] for c in cmds.values()), "the read is marked read-only and every command carries a voice phrase")
    check(set(cmds["PUT /check-in/settings"]["input"]["properties"]) == set(mod.KEYS), "the settings command takes exactly the check-in's keys")
    check(not any(w in p for (_, p) in route for w in ("queue", "launch", "release", "build")), "no check-in route queues, launches or releases a build")
    print(f"check-in routes: {n} checks passed")


if __name__ == "__main__":
    main()
