"""Watchdog status routes on fixture logs: the document, never an error, run needs confirm, a stuck build is said once.

    python apps/console-web/plugins/watchdog-status/server/test_routes.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[2] / "server"
sys.path.insert(0, str(SERVER))
os.environ["AXF_WATCHDOG_STATUS_NO_WATCH"] = "1"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import console_context as cx  # noqa: E402

spec = importlib.util.spec_from_file_location("watchdog_status_plugin", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
plugin = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
sys.modules["watchdog_status_plugin"] = plugin
spec.loader.exec_module(plugin)  # type: ignore[union-attr]
routes = sys.modules["watchdog_status_plugin.routes"]

NOW = datetime(2026, 12, 5, 21, 37, tzinfo=timezone.utc)
passed = 0


def check(cond: bool, what: str) -> None:
    global passed
    if not cond:
        raise AssertionError(what)
    passed += 1


def at(minutes_ago: float) -> str:
    return (NOW - timedelta(minutes=minutes_ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def place(logs: dict[str, list[str]], builds: list[dict] | None = None) -> Path:
    """A fixture VPS: logs, their cron files, a builds store; no systemd, no snapshot, no session watchdog record."""
    d = Path(tempfile.mkdtemp(prefix="watchdog-status-"))
    for sub in ("log", "cron", "snap", "es", "loop"):
        (d / sub).mkdir()
    for name, lines in logs.items():
        (d / "log" / f"{name}.log").write_text("\n".join(lines) + "\n")
        (d / "cron" / name).write_text("* * * * * root true\n")
    (d / "builds.json").write_text(json.dumps({"builds": builds or []}))
    os.environ.update({
        "AXF_WATCHDOG_STATUS_NOW": at(0), "AXF_WATCHDOG_STATUS_LOG_DIR": str(d / "log"), "AXF_WATCHDOG_STATUS_CRON_DIR": str(d / "cron"),
        "AXF_PIPELINE_STATUS_DIR": str(d / "snap"), "AXF_EXPECTED_STATE_DIR": str(d / "es"), "AXF_LOOP_SHARED": str(d / "loop"), "AXF_LOOP_DATA": str(d / "loop"),
        "AXHUB_PROJECTS_DIR": str(d / "no-projects"), "AXF_WATCHDOG_STATUS_BUILDS": str(d / "builds.json"), "AXF_SYSTEMCTL": "off", "AXF_JOURNALCTL": "off",
        "AXF_PIPELINE_STATUS_HOST": "0", "AXF_SERVICE_ACT_SPAWN": "off",
    })
    routes._cache["value"] = None
    return d


def client() -> TestClient:
    app = FastAPI()
    app.include_router(plugin.router, prefix="/api/plugins/watchdog-status")
    return TestClient(app)


def watcher(doc: dict, wid: str) -> dict:
    return next(w for w in doc["watchers"] if w["id"] == wid)


def test_status() -> None:
    place({
        "axf-watchdog-l2": [f"{at(5 * 1440)} 0 issue(s), 0 action(s)"],
        "axf-watchdog-audits": [f"{at(20)} ran verify:exit 1 model-gate:ok build-origin:ok"],
    }, builds=[{"id": "b-0007", "status": "failed", "failedFrom": "building", "statusAt": at(1500)}, {"id": "w1", "status": "split", "statusAt": at(1448)}])
    r = client().get("/api/plugins/watchdog-status/status")
    doc = r.json()
    check(r.status_code == 200 and doc["$axf"] == "watchdog-status@1" and doc["at"] == at(0), "the document is answered")
    check([w["id"] for w in doc["watchers"]] == list(routes.WATCHER_IDS), "the five watchers, in order")
    l2, audit = watcher(doc, "pipeline-layer2"), watcher(doc, "audit")
    check(l2["stale"] is True and l2["lastResult"] == "ok" and l2["lastPassAt"] == at(5 * 1440), "a log with no pass for 5 days is stale")
    check(audit["lastResult"] == "failed" and audit["stale"] is False and "verify:exit 1" in audit["lastLine"], '"verify:exit 1" is failed')
    sess, rec = watcher(doc, "session-watchdog"), watcher(doc, "recovery")
    check(sess["lastResult"] == "never" and sess["stale"] is True, "a watcher whose source cannot be read is never and stale")
    check(rec["state"] == "retired" and rec["stale"] is False, "the recovery watchdog with no schedule is retired, not stale")
    check([s["build"] for s in doc["stuck"]] == ["b-0007", "w1"] and doc["stuck"][1]["minutes"] == 1448, "the builds that stand still")
    check(isinstance(doc["standingSessions"], list), "standing sessions is a list")


def test_never_an_error() -> None:
    place({})
    os.environ["AXF_WATCHDOG_STATUS_CLI"] = "/nonexistent/status.mjs"
    try:
        r = client().get("/api/plugins/watchdog-status/status")
    finally:
        del os.environ["AXF_WATCHDOG_STATUS_CLI"]
    doc = r.json()
    check(r.status_code == 200 and doc["error"] and len(doc["watchers"]) == 5, "a reader that cannot run is still a document")
    check(all(w["lastResult"] == "never" and w["stale"] is True for w in doc["watchers"]), "every watcher never and stale")
    table = json.loads(os.popen(f"node {HERE.parent / 'status.mjs'} watchers --json").read())["watchers"]
    check([(w["id"], w["label"], w["every"], w["staleAfterMin"]) for w in table] == list(routes.WATCHERS), "the route's table is status.mjs's")


def test_run() -> None:
    d = place({"axf-watchdog-audits": [f"{at(20)} ran verify:ok model-gate:ok build-origin:ok"]})
    c = client()
    r = c.post("/api/plugins/watchdog-status/run/audit", json={})
    check(r.status_code == 428 and r.json()["code"] == "confirm_required", "run without confirm is refused with confirm_required")
    check(c.post("/api/plugins/watchdog-status/run/audit").status_code == 428, "no body is no confirm")
    check(c.post("/api/plugins/watchdog-status/run/nope", json={"confirm": True}).status_code == 404, "an id nobody has is 404")
    ok = c.post("/api/plugins/watchdog-status/run/audit", json={"confirm": True, "by": "test"})
    body = ok.json()
    check(ok.status_code == 200 and body["ok"] and body["watcher"] == "audit" and body["service"] == "watchdog-audits", "with confirm the pass is asked for")
    asked = [json.loads(f.read_text()) for f in (d / "snap" / "service-requests").glob("*.json")]
    check(len(asked) == 1 and asked[0]["id"] == "watchdog-audits" and asked[0]["action"] == "run" and asked[0]["by"] == "test", "the console files the request the VPS picks up")
    yes = c.post("/api/plugins/watchdog-status/run/pipeline-layer2", json={"yes": True})
    check(yes.status_code == 200 and yes.json()["service"] == "watchdog-l2", "yes is the same as confirm")


def test_stuck_alert_once() -> None:
    raised: list[dict] = []
    resolved: list[str] = []
    cx.set_context(raise_alert=lambda inp: raised.append(inp) or inp, resolve_alerts=lambda keys: resolved.extend(keys))
    w = routes.StuckWatch()
    row = {"build": "b-0007", "status": "failed", "minutes": 1500, "why": "failed at building and nothing moved it"}
    first = w.once({"stuck": [row]})
    again = w.once({"stuck": [{**row, "minutes": 1505}]})
    check(first["raised"] == ["watchdog-status:stuck:b-0007:failed"] and again["raised"] == [] and len(raised) == 1, "a stuck build alerts once")
    a = raised[0]
    check(a["source"] == "watchdog-status" and a["severity"] == "error" and a["meta"]["type"] == "watchdog-status.stuck" and "b-0007" in a["title"], "the alert says which build, as an error (pushed)")
    check(w.once({"stuck": [], "error": "unreadable"})["resolved"] == [] and not resolved, "an unreadable status resolves nothing")
    moved = w.once({"stuck": []})
    check(moved["resolved"] == ["watchdog-status:stuck:b-0007:failed"] and resolved == moved["resolved"], "the alert is resolved when the build moves")
    check(w.once({"stuck": [row]})["raised"] == ["watchdog-status:stuck:b-0007:failed"] and len(raised) == 2, "stuck again is said again")
    types = json.loads((HERE.parent / "notify.json").read_text())["types"]
    check(any(t["id"] == routes.TYPE_STUCK and t["match"] == {"source": routes.ALERT_SOURCE, "keyPrefix": "watchdog-status:stuck:"} for t in types), "the alert type is declared in notify.json")


if __name__ == "__main__":
    for t in (test_status, test_never_an_error, test_run, test_stuck_alert_once):
        t()
    print(f"watchdog-status routes: {passed} checks passed")
