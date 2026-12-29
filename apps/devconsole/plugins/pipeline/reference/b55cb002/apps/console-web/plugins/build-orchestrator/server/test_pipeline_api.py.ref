"""Status API parity (server/pipeline_api.py): MCP and voice read the same endpoint as REST and the CLI.

  python3 apps/console-web/plugins/build-orchestrator/server/test_pipeline_api.py

The console serves the pipeline status at GET /api/pipeline/status, /events and /service (server/pipeline_status.py).
The plugin commands pipeline-snapshot / pipeline-events / pipeline-service are the MCP tools pipeline_status,
pipeline_events and pipeline_service, and carry the voice phrases. Here: the plugin routes answer exactly what the REST
routes answer (the same reader, the same cache), every route has its command, the three tool names are declared, and
the CLI asks for the same paths. A temp builds store and temp folders.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))
TMP = Path(tempfile.mkdtemp(prefix="axf-pipeline-api-"))
os.environ.update({"AXF_BUILDS_STORE": str(TMP / "store.json"), "AXF_BUILD_IDS_DIR": str(TMP / "ids"), "AXF_BUILD_ITEMS_MODE": "local", "AXF_BUILDS_LIVE": "0", "AXF_BUILDS_EXPORT": "0",
                   "AXF_BUILD_HOOKS": "0", "AXF_DATA_URL": "off", "AXF_SLOTS_DIR": str(TMP / "slots"), "AXF_MAIN_HOLD_FILE": str(TMP / "main-hold.json"), "AXF_MODEL_TRIAGE_DIR": str(TMP / "triage"),
                   "AXF_PIPELINE_STATUS_DIR": str(TMP / "status"), "AXF_PIPELINE_STATUS_CHECKOUT": str(TMP / "none"), "AXF_SYSTEMCTL": str(TMP / "no-systemctl"), "AXF_CRON_DIR": str(TMP / "cron"),
                   "AXF_LOG_DIR": str(TMP / "log"), "AXF_LANDER_LOG": str(TMP / "lander.log"), "AXF_EXPECTED_STATE_DIR": str(TMP / "es"), "AXF_REAPER": "off", "AXF_PIPELINE_STATUS_HOST": "1"})
(TMP / "store.json").write_text(json.dumps({"$axf": "builds@1", "rev": 1, "builds": [
    {"id": "par", "title": "Parity", "flow": "pipeline-2", "status": "building", "statusAt": "2026-12-01T11:00:00.000Z", "steps": [{"id": "s1", "text": "x", "model": "Opus", "status": "building"}], "createdAt": "2026-12-01T10:00:00.000Z"}]}))
(TMP / "lander.log").write_text("2026-12-01T11:30:00.000Z par failed in running-ci, attempt 1: CI is red\n")

import pipeline_status as PS  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


def main() -> None:
    spec = importlib.util.spec_from_file_location("orch_pipeline_api", HERE / "pipeline_api.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    app = FastAPI()
    app.include_router(PS.router_for(lambda: None))                                  # REST: /api/pipeline/*
    app.include_router(mod.router_for(), prefix="/api/plugins/build-orchestrator")    # the plugin commands' routes
    c = TestClient(app)
    P = "/api/plugins/build-orchestrator"

    rest = c.get("/api/pipeline/status").json()
    cmd = c.get(f"{P}/pipeline-status").json()
    check(rest["ok"] and cmd == rest and cmd["snapshot"]["$axf"] == "pipeline-snapshot@1", "pipeline_status (MCP, voice) answers exactly what GET /api/pipeline/status answers")
    check(cmd["snapshot"]["active"]["id"] == "par" and "fresh" in cmd and "ageSec" in cmd, "with the active build and how fresh it is")

    rest = c.get("/api/pipeline/service").json()
    cmd = c.get(f"{P}/pipeline-service").json()
    check(cmd == rest and len(cmd["services"]) >= 10, "the services list is the same")
    one_rest = c.get("/api/pipeline/service/lander")
    one_cmd = c.get(f"{P}/pipeline-service/lander")
    check(one_cmd.json() == one_rest.json() and one_cmd.json()["service"]["id"] == "lander" and one_cmd.json()["service"]["settings"]["cli"] == "node deploy/lander/settings.mjs get", "pipeline_service answers exactly what GET /api/pipeline/service/<id> answers")
    check(c.get(f"{P}/pipeline-service/nope").status_code == 404 and c.get("/api/pipeline/service/nope").status_code == 404, "an id nobody has is a 404 on both")
    by_unit = c.get(f"{P}/pipeline-service/axf-lander").json()
    check(by_unit["service"]["id"] == "lander", "a service is found by its unit name too")

    b_rest = c.get("/api/pipeline/build/par")
    b_cmd = c.get(f"{P}/pipeline-build/par")
    strip_at = lambda d: {k: v for k, v in d.items() if k != "generatedAt"} | {"build": {k: v for k, v in d["build"].items() if k != "ageSec"}}  # noqa: E731
    check(b_cmd.status_code == 200 and strip_at(b_cmd.json()) == strip_at(b_rest.json()) and b_cmd.json()["build"]["id"] == "par" and "history" in b_cmd.json()["build"] and "log" in b_cmd.json()["build"],
          "pipeline_build answers what GET /api/pipeline/build/<id> answers: history, steps, session, PR and log tail")
    check(c.get(f"{P}/pipeline-build/nope").status_code == 404 and c.get("/api/pipeline/build/nope").status_code == 404 and c.get("/api/pipeline/build/bad%20id!").status_code == 400, "an id nobody has is a 404; a bad id a 400")

    ev_rest = c.get("/api/pipeline/events", params={"limit": 5}).json()
    ev_cmd = c.get(f"{P}/pipeline-events", params={"limit": 5}).json()
    strip = lambda e: {k: v for k, v in e.items() if k != "generatedAt"}  # noqa: E731
    check(strip(ev_cmd) == strip(ev_rest) and any(e["source"] == "lander" for e in ev_cmd["events"]) and ev_cmd["cursor"], "pipeline_events answers what GET /api/pipeline/events answers")
    since = c.get(f"{P}/pipeline-events", params={"since": ev_cmd["cursor"]}).json()
    check(since["events"] == [], "and takes the since cursor")

    # every plugin route has its command; the three MCP tool names are declared; every command carries a voice phrase
    plugin = json.loads((HERE.parent / "plugin.json").read_text())
    every = {x["route"]: x for x in plugin["commands"]["items"] if "/pipeline-" in x["route"]}
    cmds = {k: v for k, v in every.items() if k.startswith("GET ")}
    routes = {f"{next(iter(r.methods))} {r.path}" for r in mod.router_for().routes}
    check(set(every) == routes and len(routes) == 6, f"every route has its plugin command ({sorted(routes)})")
    sw = every["POST /pipeline-service/{service}"]
    check(sw.get("tool") == "pipeline_service_act" and sw.get("destructive") is True and sw["input"]["properties"]["action"]["enum"] == ["on", "off", "run"] and "confirm" in sw["input"]["properties"] and "Say '" in sw["description"],
          "the service switch is the MCP tool pipeline_service_act: on, off, run, with confirm and a voice phrase")
    tools = {x.get("tool") for x in cmds.values()}
    check({"pipeline_status", "pipeline_events", "pipeline_service", "pipeline_build"} <= tools, "the MCP tools pipeline_status, pipeline_events, pipeline_service and pipeline_build are declared")
    check(all(x.get("readOnly") is True and "Say '" in x["description"] for x in cmds.values()), "every one is read-only and carries a voice phrase")
    check(cmds["GET /pipeline-service/{service}"]["input"]["required"] == ["service"] and set(cmds["GET /pipeline-events"]["input"]["properties"]) == {"since", "limit", "build", "service"}, "the commands take the route's own inputs")

    # the CLI asks for the same paths (framework/cli/pipeline-cli.mjs requestOf)
    import subprocess
    out = subprocess.run(["node", "--input-type=module", "-e", "import { requestOf } from './framework/cli/pipeline-cli.mjs'; console.log(JSON.stringify([requestOf('status').path, requestOf('events').path, requestOf('service').path, requestOf('service', { id: 'lander' }).path]))"],
                         cwd=ROOT, capture_output=True, text=True, timeout=60)
    paths = json.loads(out.stdout.strip())
    rest_routes = {r.path for r in PS.router_for(lambda: None).routes}
    check("/api/pipeline/build/{build}" in rest_routes, "the build detail has its REST route")
    check(paths == ["/api/pipeline/status", "/api/pipeline/events", "/api/pipeline/service", "/api/pipeline/service/lander"] and {"/api/pipeline/status", "/api/pipeline/events", "/api/pipeline/service", "/api/pipeline/service/{service}"} <= rest_routes,
          "axf pipeline status | events | service ask for the routes REST serves")

    # the drawer's actions: the build detail says which fit; one command (REST, MCP, voice) and one CLI verb run them
    check(b_cmd.json()["build"]["actions"] == ["stop", "archive"], "the build detail says which actions fit the build where it is")
    act = next(x for x in plugin["commands"]["items"] if x["id"] == "pipeline-act")
    enum = act["input"]["properties"]["action"]["enum"]
    check({"hold", "stop", "release", "retry", "archive"} <= set(enum) and "confirm" in act["input"]["properties"], "pipeline-act offers hold, stop, release, retry and archive, with confirm")
    check(all(f"'{w} the " in act["description"] for w in ("stop", "release", "archive", "retry")), "and carries a voice phrase for each")
    src = (HERE / "__init__.py").read_text()
    check('CONFIRM_ACTIONS = ("stop", "archive")' in src and "in CONFIRM_ACTIONS and body.get(\"confirm\") is not True" in src, "the route refuses stop and archive without confirm: true")
    out = subprocess.run(["node", "--input-type=module", "-e", "import { requestOf, ACTIONS, CONFIRM_ACTIONS } from './framework/cli/pipeline-cli.mjs'; console.log(JSON.stringify([requestOf('act', { id: 'par', action: 'hold' }).path, ACTIONS, CONFIRM_ACTIONS]))"],
                         cwd=ROOT, capture_output=True, text=True, timeout=60)
    act_path, cli_actions, cli_confirm = json.loads(out.stdout.strip())
    check(act_path == f"{P}/pipeline/act" and set(cli_actions) <= set(enum) and "queue" not in cli_actions and cli_confirm == ["stop", "archive"], "axf pipeline act posts to the same route, without queue")

    # the switch: the plugin route (MCP, voice) answers what REST answers, and the CLI posts to the REST route
    os.environ.update({"AXF_PIPELINE_STATUS_HOST": "0", "AXF_SYSTEMD_DIR": str(TMP / "sd"), "AXF_CRON_DIR": str(TMP / "cron")})
    a_rest = c.post("/api/pipeline/service/gate-drill", json={"action": "run"})
    a_cmd = c.post(f"{P}/pipeline-service/gate-drill", json={"action": "run"})
    same = lambda d: {k: v for k, v in d.items() if k != "requested"}  # noqa: E731
    check(a_cmd.status_code == 200 and same(a_cmd.json()) == same(a_rest.json()) and a_cmd.json()["requested"], "pipeline_service_act answers what POST /api/pipeline/service/<id> answers")
    check(c.post(f"{P}/pipeline-service/gate-drill", json={"action": "off"}).status_code == 400 and c.post(f"{P}/pipeline-service/nope", json={"action": "on"}).status_code == 404, "off without confirm is a 400 and an unknown service a 404 there too")
    out = subprocess.run(["node", "--input-type=module", "-e", "import { requestOf } from './framework/cli/pipeline-cli.mjs'; const r = requestOf('service', { id: 'gate-drill', action: 'off', yes: true }); console.log(JSON.stringify([r.method, r.path, r.body]))"],
                         cwd=ROOT, capture_output=True, text=True, timeout=60)
    check(json.loads(out.stdout.strip()) == ["POST", "/api/pipeline/service/gate-drill", {"action": "off", "confirm": True}] and "/api/pipeline/service/{service}" in {r.path for r in PS.router_for(lambda: None).routes if "POST" in r.methods},
          "axf pipeline service <id> on|off|run posts to the route REST serves")
    print(f"pipeline status API parity: {n} checks passed")


if __name__ == "__main__":
    main()
