"""The gate drill's console routes (gate-drill@1, server/gate_drill.py) against scratch folders.

  python3 apps/console-web/plugins/build-orchestrator/server/test_gate_drill.py

Every route runs the real CLI (deploy/gate-drill/drill.mjs), so this is the same path as MCP (the gate-drill-* plugin
commands), the CLI and voice: the last report, the gate list, and a run. From the console's container a run is a
request the host answers; on the host it runs (one gate here, to keep the test short) in a sandbox and the report
comes back. Every route has its plugin command. The drill's reports go to a temp folder; no alert leaves the test.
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


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="axf-gate-drill-api-"))
    os.environ.update({"AXF_GATE_DRILL_DIR": str(tmp / "reports"), "AXF_GATE_DRILL_NOTIFY_LOG": str(tmp / "alerts.jsonl"), "AXF_GATE_DRILL_HOST": "0"})
    spec = importlib.util.spec_from_file_location("orch_gate_drill", HERE / "gate_drill.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    who = {"name": ""}
    router = mod.router_for(lambda request: who["name"])
    route = {(next(iter(r.methods)), r.path): r.endpoint for r in router.routes}
    run = asyncio.run

    last = route[("GET", "/gate-drill")]()
    check(last["ran"] is False and len(last["gates"]) >= 9, "before the first run: not run yet, with the gates it will run")
    gates = route[("GET", "/gate-drill/gates")]()["gates"]
    ids = [g["id"] for g in gates]
    check(all(g["label"] and g["plants"] for g in gates) and {"split-no-id", "split-bad-id", "second-active", "stopped-relaunch", "rogue-session", "stray-claude", "store-unreadable", "ci-red-fix-pr", "credits-switch"} <= set(ids), "the gate list names every gate and what it plants")

    # from the console's container: the host is asked
    who["name"] = "Brett"
    r = run(route[("POST", "/gate-drill/run")](Req({})))
    req = json.loads((tmp / "reports" / "run-request.json").read_text())
    check(r["ran"] is False and r["requested"] and req["by"] == "console:Brett", "from the console a run is a request for the host, under the asker's name")
    check(route[("GET", "/gate-drill")]()["requested"] == r["requested"], "the last report says a run is on its way")

    # on the host: it runs here, in a sandbox, and answers with the report
    os.environ["AXF_GATE_DRILL_HOST"] = "1"
    who["name"] = ""
    r = run(route[("POST", "/gate-drill/run")](Req({"gate": "second-active", "by": "mcp"})))
    check(r["ran"] is True and r["sandbox"] is True and r["total"] == 1 and r["caught"] == 1 and r["gates"][0]["id"] == "second-active" and r["by"] == "mcp", "on the host a run answers with the report (one gate: a spot check)")
    check(not (tmp / "alerts.jsonl").exists(), "every gate caught: no phone alert")
    try:
        run(route[("POST", "/gate-drill/run")](Req({"gate": "no-such-gate"})))
        check(False, "an unknown gate is refused")
    except Exception as e:  # noqa: BLE001
        check(getattr(e, "status_code", 0) == 400, "an unknown gate is refused (400)")

    plugin = json.loads((HERE.parent / "plugin.json").read_text())
    cmds = {c["route"]: c for c in plugin["commands"]["items"] if c["id"].startswith("gate-drill-")}
    routes = {f"{m} {p}" for (m, p) in route}
    check(set(cmds) == routes and len(routes) == 3, f"every gate-drill route has its plugin command ({sorted(routes)})")
    check(cmds["GET /gate-drill"].get("readOnly") is True and cmds["GET /gate-drill/gates"].get("readOnly") is True and "readOnly" not in cmds["POST /gate-drill/run"], "the reads are read-only, the run is not")
    check(all("Say '" in c["description"] for c in cmds.values()), "every command carries a voice phrase")
    notify = json.loads((HERE.parent / "notify.json").read_text())
    check(any(t["id"] == "gate-drill.miss" and t["match"] == {"source": "pipeline", "keyPrefix": "gate-drill:miss:"} for t in notify["types"]), "the miss alert is declared in notify.json")
    print(f"gate-drill routes: {n} checks passed")


if __name__ == "__main__":
    main()
