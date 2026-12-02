"""Self-test for GET /api/pipeline/status (python apps/console-web/server/test_pipeline_status.py).

The route answers the pipeline snapshot (pipeline-snapshot@1) made by deploy/pipeline-status/status.mjs:
1. on the VPS host: made now (source live);
2. in the console's container: the snapshot the VPS wrote last (source host-file), fresh or stale, never refused for
   being old;
3. before the VPS has written one: made by the console from what it can read (source console), saying so in `missing`;
4. behind the console's auth, and a 503 with a reason only when there is nothing to answer.
Everything runs against a temp builds store and temp folders.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
TMP = Path(tempfile.mkdtemp(prefix="axf-pipeline-status-api-"))
os.environ.update({"AXF_BUILDS_STORE": str(TMP / "store.json"), "AXF_BUILD_IDS_DIR": str(TMP / "ids"), "AXF_BUILD_ITEMS_MODE": "local", "AXF_BUILDS_LIVE": "0", "AXF_BUILDS_EXPORT": "0",
                   "AXF_BUILD_HOOKS": "0", "AXF_DATA_URL": "off", "AXF_SLOTS_DIR": str(TMP / "slots"), "AXF_MAIN_HOLD_FILE": str(TMP / "main-hold.json"), "AXF_MODEL_TRIAGE_DIR": str(TMP / "triage"),
                   "AXF_PIPELINE_STATUS_DIR": str(TMP / "status"), "AXF_PIPELINE_STATUS_CHECKOUT": str(TMP / "no-checkout"), "AXF_REAPER": "off"})
os.environ.pop("AXF_PIPELINE_STATUS_HOST", None)
(TMP / "store.json").write_text(json.dumps({"$axf": "builds@1", "rev": 1, "builds": [
    {"id": "one", "title": "One", "status": "pending", "steps": [], "createdAt": "2026-12-01T10:00:00.000Z", "updatedAt": "2026-12-01T10:00:00.000Z"},
    {"id": "two", "title": "Two", "flow": "pipeline-2", "status": "building", "statusAt": "2026-12-01T11:00:00.000Z", "steps": [{"id": "s1", "text": "x", "model": "Opus", "status": "building"}], "createdAt": "2026-12-01T10:00:00.000Z"}]}))

import pipeline_status as PS  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


def fresh_read() -> dict:
    PS._cache.update(at=0.0, value=None)
    return PS.read_status()


def main() -> None:
    # 3. nothing written yet: the console makes one itself and says so
    r = fresh_read()
    snap = r["snapshot"]
    check(r["ok"] and r["source"] == "console" and snap["$axf"] == "pipeline-snapshot@1", "before the VPS has written one, the console answers from what it can read")
    check(any("has not written a pipeline status yet" in m for m in snap["missing"]), "and says so in missing")
    stages = {s["id"]: [b["id"] for b in s["builds"]] for s in snap["stages"]}
    check(stages["pending"] == ["one"] and stages["building"] == ["two"] and [s["id"] for s in snap["stages"]] == ["pending", "queued", "preparing", "building", "built", "landing", "landed", "installed"], "the stages run Pending through Installed, each build on its own")
    check(snap["active"]["id"] == "two" and isinstance(snap["gates"], list) and len(snap["gates"]) == 8 and "generatedAt" in snap and set(snap["attention"]) == {"held", "stopped", "failed", "stuck"}, "the active build, the gates, the attention lists and generatedAt are there")

    # 2. the VPS wrote one: that is what the console serves
    check((PS.run("write") or {}).get("ok") is True, "the VPS writes its snapshot (status.mjs write)")
    r = fresh_read()
    check(r["source"] == "host-file" and r["fresh"] is True and r["ageSec"] <= 30 and r["maxAgeSec"] == 180, "the console serves the VPS's last snapshot, fresh")
    f = TMP / "status" / "snapshot.json"
    old = json.loads(f.read_text())
    old["generatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 900))
    f.write_text(json.dumps(old))
    r = fresh_read()
    check(r["ok"] and r["fresh"] is False and r["ageSec"] >= 900 and r["snapshot"]["generatedAt"] == old["generatedAt"], "a stale snapshot is still answered, marked not fresh, with its own time")
    again = PS.read_status()
    check(again is r, "a poll a moment later is answered from the cache")

    # 1. on the host: made now
    os.environ["AXF_PIPELINE_STATUS_HOST"] = "1"
    r = fresh_read()
    check(r["source"] == "live" and r["fresh"] is True and r["snapshot"]["generatedAt"] != old["generatedAt"], "on the VPS host the snapshot is made now")
    os.environ.pop("AXF_PIPELINE_STATUS_HOST")

    # 4. the route: behind auth; 503 with a reason when there is nothing to answer
    def auth() -> None:
        raise HTTPException(401, "token")
    app = FastAPI()
    app.include_router(PS.router_for(auth))
    check(TestClient(app).get("/api/pipeline/status").status_code == 401, "the route is behind the console's auth")
    app2 = FastAPI()
    app2.include_router(PS.router_for(lambda: None))
    c = TestClient(app2)
    PS._cache.update(at=0.0, value=None)
    ok = c.get("/api/pipeline/status")
    check(ok.status_code == 200 and ok.json()["snapshot"]["$axf"] == "pipeline-snapshot@1", "GET /api/pipeline/status answers the snapshot")
    real = PS.CLI
    PS.CLI = TMP / "no-such-cli.mjs"
    PS._cache.update(at=0.0, value=None)
    bad = c.get("/api/pipeline/status")
    check(bad.status_code == 503 and bad.json()["detail"], "nothing to answer at all: 503 with the reason")
    PS.CLI = real

    # the activity feed: GET /api/pipeline/events, with the since cursor
    os.environ.update({"AXF_LANDER_LOG": str(TMP / "lander.log"), "AXF_EXPECTED_STATE_DIR": str(TMP / "es")})
    (TMP / "es").mkdir(exist_ok=True)
    now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    (TMP / "lander.log").write_text(f"{now} -  nothing to land\n{now} two failed in running-ci, attempt 1: CI is red\n")
    (TMP / "es" / "watchdog.jsonl").write_text(json.dumps({"at": now, "dryRun": False, "actions": [{"kind": "kill-session", "target": "session axf-rogue--x", "build": "rogue", "why": "no build"}], "lines": ["stopped session axf-rogue--x: no build"]}) + "\n")
    ev = c.get("/api/pipeline/events")
    body = ev.json()
    check(ev.status_code == 200 and body["$axf"] == "pipeline-events@1" and body["cursor"] and {e["source"] for e in body["events"]} >= {"lander", "watchdog"}, "GET /api/pipeline/events answers the feed from its sources")
    check(not any("nothing to land" in e["text"] for e in body["events"]) and all(set(e) >= {"id", "at", "source", "service", "build", "kind", "text"} for e in body["events"]), "idle lander ticks are not events; every event says when, where and what")
    again = c.get("/api/pipeline/events", params={"since": body["cursor"]}).json()
    check(again["events"] == [], "with the cursor, only what happened since: nothing")
    with (TMP / "lander.log").open("a") as f:
        f.write(time.strftime("%Y-%m-%dT%H:%M:%S.999Z", time.gmtime(time.time() + 2)) + " two fix attempt 1 started\n")
    more = c.get("/api/pipeline/events", params={"since": body["cursor"]}).json()
    check([(e["source"], e["build"], e["kind"]) for e in more["events"]] == [("lander", "two", "fix")], "then exactly the new event")
    check(all(e["service"] == "lander" for e in c.get("/api/pipeline/events", params={"service": "lander"}).json()["events"]) and len(c.get("/api/pipeline/events", params={"limit": 1}).json()["events"]) == 1, "service and limit narrow it")
    check(TestClient(app).get("/api/pipeline/events").status_code == 401, "the feed is behind the console's auth too")

    # a service's switch: POST /api/pipeline/service/<id> { action: on | off | run, confirm? }
    sd, cron = TMP / "systemd", TMP / "cron.d"
    sd.mkdir(exist_ok=True)
    cron.mkdir(exist_ok=True)
    (sd / "axf-gate-drill.timer").write_text("[Timer]\n")
    (cron / "axf-reaper").write_text("*/10 * * * * root node reaper.mjs >> /var/log/axf-reaper.log 2>&1\n")
    fake = TMP / "systemctl"
    fake.write_text(f"#!/bin/sh\necho \"$*\" >> {TMP / 'systemctl.calls'}\nexit 0\n")
    fake.chmod(0o755)
    os.environ.update({"AXF_SYSTEMD_DIR": str(sd), "AXF_CRON_DIR": str(cron), "AXF_SYSTEMCTL": str(fake), "AXF_PIPELINE_STATUS_HOST": "0", "AXF_SERVICE_ACT_SPAWN": "off",
                       "AXF_LANDER_DIR": str(TMP / "lander"), "AXF_LOOP_DATA": str(TMP / "loop"), "AXF_LOOP_SHARED": str(TMP / "loop"), "AXF_LOOP_HOST": "0"})
    post = lambda sid, **body: c.post(f"/api/pipeline/service/{sid}", json=body)  # noqa: E731
    asked = post("gate-drill", action="run")
    check(asked.status_code == 200 and asked.json()["requested"] and "Asked the VPS to run Gate drill now" in asked.json()["say"] and len(list((TMP / "status" / "service-requests").glob("*.json"))) == 1,
          "from the console's container a timer's switch is a request the host does")
    check(not (TMP / "systemctl.calls").exists(), "and nothing is run in the container")
    no = post("reaper", action="off")
    check(no.status_code == 400 and "confirm" in no.json()["detail"], "off without confirm: true is refused")
    check(post("reaper", action="off", confirm=True).status_code == 200, "off with confirm goes through")
    check(post("ssh", action="on").status_code == 404 and post("gate-drill", action="explode").status_code == 400 and post("bad id!", action="on").status_code == 400, "a unit that is not the pipeline's is a 404; a bad action or id a 400")
    lander_off = post("lander", action="off", confirm=True)
    check(lander_off.status_code == 200 and "requested" not in lander_off.json() and json.loads((TMP / "lander" / "config.json").read_text())["enabled"] is False, "the lander's switch is its own enabled setting, saved at once")
    os.environ["AXF_PIPELINE_STATUS_HOST"] = "1"
    done = post("gate-drill", action="on")
    check(done.status_code == 200 and "requested" not in done.json() and (TMP / "systemctl.calls").read_text().strip().endswith("enable --now axf-gate-drill.timer"), "on the host the switch is done there and then")
    os.environ["AXF_PIPELINE_STATUS_HOST"] = "0"
    check(TestClient(app).post("/api/pipeline/service/gate-drill", json={"action": "on"}).status_code == 401, "the switch is behind the console's auth")
    print(f"pipeline status (REST): {n} checks passed")


if __name__ == "__main__":
    main()
