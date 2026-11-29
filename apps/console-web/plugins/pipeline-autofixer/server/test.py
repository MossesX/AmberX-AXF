#!/usr/bin/env python3
"""Self-test for the Pipeline Autofixer's server routes, on seeded rows in a temporary plugin data folder.

    python3 apps/console-web/plugins/pipeline-autofixer/server/test.py

Seeds runs, task memory, activities, terminal chunks and missing things the way autofixer.mjs and transcript.mjs write
them, then checks every route: status and totals, the activity list (newest first, state and after filters, details
on the single row), task and reread, missing, terminal paging and its SSE stream, the events stream and its diff,
start and stop (two-step confirm, host commands through a fake runner) and the health@1 check with its auto fix.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
CONSOLE_SERVER = PLUGIN.parents[1] / "server"
TMP = Path(tempfile.mkdtemp(prefix="axf-autofix-test-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(TMP / "plugins")
os.environ["AXF_DATA_STORE_DIR"] = str(TMP / "data-store")  # no mode.json: every namespace is local
os.environ["AXF_AUTOFIX_NO_HEALTH"] = "1"
os.environ["AXF_AUTOFIX_HOST"] = "off"
os.environ["AXF_AUTOFIX_NOW"] = "2026-11-28T12:30:00.000Z"
os.environ.pop("AXF_DATA_URL", None)
sys.path.insert(0, str(CONSOLE_SERVER))

import plugin_services  # noqa: E402

plugin_services.configure(lambda folder: True)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.pipeline_autofixer_test", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
R = sys.modules["axf_console_plugins.pipeline_autofixer_test.routes"]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
n_ok = 0


def check(cond, msg):
    global n_ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    n_ok += 1
    print(f"  ✓ {msg}")


DATA = TMP / "plugins" / "pipeline-autofixer"


def put(rel: str, doc) -> None:
    p = DATA / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(doc))


def act(i: int, state: str, kind: str = "action", title: str = "", start: str = "", end: str = "", cost: float = 0, run: str = "run-2", **details):
    return {"id": f"a{i}", "runId": run, "kind": kind, "title": title or f"step {i}", "state": state, "startedAt": start,
            "endedAt": end, "durationMs": 0, "costUsd": cost,
            "details": {"commands": [], "output": "", "errors": [], "files": [], "prs": [], "ciRuns": [], **details}}


def seed(run_state: str = "running", last_seen: str = "2026-11-28T12:29:00.000Z") -> None:
    put("runs.json", {"$axf": "autofix-runs@1", "current": "run-2", "runs": [
        {"id": "run-2", "state": run_state, "startedAt": "2026-11-28T12:00:00.000Z", "lastSeenAt": last_seen, "session": "axf-pipeline-autofixer",
         "model": "opus", "costUsd": 1.5, "lastTaskReadAt": "2026-11-28T12:20:00.000Z", "title": "Fix the pipeline", "progress": 0.33},
        {"id": "run-1", "state": "stopped", "startedAt": "2026-11-27T10:00:00.000Z", "lastSeenAt": "2026-11-27T11:00:00.000Z", "costUsd": 4}]})
    put("task.json", {"$axf": "autofix-task@1", "updatedAt": "2026-11-28T12:25:00.000Z", "rereadDueAt": "2026-11-28T12:40:00.000Z",
                      "doing": [{"id": "t-fix-ci", "text": "fix CI", "state": "doing"}],
                      "done": [{"id": "t-probe", "text": "probe", "state": "done"}],
                      "next": [{"id": "t-land", "text": "land", "state": "next"}, {"id": "t-fix-ci", "text": "fix CI", "state": "next"}],
                      "notes": "watch the slots"})
    put("activities/run-2/a1.json", act(1, "pass", "check", "slots free", "2026-11-28T12:01:00.000Z", "2026-11-28T12:01:30.000Z", 0.1))
    put("activities/run-2/a2.json", act(2, "fail", "check", "lander alive", "2026-11-28T12:02:00.000Z", "2026-11-28T12:02:10.000Z", 0.2,
                                        commands=["node probes.mjs one lander"], errors=["lander dead"], output="tick stale"))
    put("activities/run-2/a3.json", act(3, "running", "fix", "restart lander", "2026-11-28T12:10:00.000Z", "", 0.3,
                                        prs=[{"number": 951, "url": "", "title": "fix lander", "state": "open"}], files=["deploy/lander/run.mjs"]))
    put("activities/run-2/a4.json", act(4, "skipped", "test", "smoke", "2026-11-28T12:05:00.000Z", "2026-11-28T12:06:00.000Z"))
    put("activities/run-1/a9.json", act(9, "pass", run="run-1", start="2026-11-27T10:05:00.000Z", end="2026-11-27T10:06:00.000Z"))
    for s in range(1, 6):
        put(f"terminal/run-2/{s:06d}.json", {"runId": "run-2", "seq": s, "stream": "in" if s == 1 else "out", "text": f"line {s}\n",
                                             "at": f"2026-11-28T12:0{s}:00.000Z", **({"cursor": {"offset": 99}} if s == 5 else {})})


seed()

print("status")
r = c.get("/p/status")
check(r.status_code == 200, "GET status answers")
s = r.json()
check(s["run"]["id"] == "run-2" and s["run"]["state"] == "running", "the current run")
t = s["totals"]
check(t["progressPct"] == 33, "progress: 1 done of 3 jobs (done + doing + next, 'fix CI' counted once)")
check((t["pass"], t["fail"], t["running"]) == (1, 1, 1), "pass / fail / running count this run's badges (skipped in none)")
check(t["costUsd"] == 1.5, "cost: the run's figure when it is larger than its activities' sum")
check(t["next"] == "land", "next: the first queued job")
check(s["live"] and not s["stale"] and not s["dead"], "live, heard from a minute ago")
check(s["failingProbes"] == 1 and s["missing"] == 0, "one failing probe, nothing missing")
check(not s["reread"]["due"] and s["reread"]["inMin"] == 10, "task memory due in 10 minutes")
check([x["id"] for x in s["runs"]] == ["run-2", "run-1"], "recent runs listed")

print("activities")
r = c.get("/p/activities")
a = r.json()
check([x["id"] for x in a["items"]] == ["a3", "a4", "a2", "a1"], "newest first")
check("details" not in a["items"][0] and a["items"][0]["counts"]["prs"] == 1, "rows carry counts, not details")
check(a["items"][0]["durationMs"] == 20 * 60_000, "a running row shows its live duration")
check(a["items"][2]["durationMs"] == 10_000, "a closed row's duration is end - start")
check([x["id"] for x in c.get("/p/activities", params={"state": "fail,pass"}).json()["items"]] == ["a2", "a1"], "state filter (comma list)")
check(c.get("/p/activities", params={"state": "bogus"}).status_code == 400, "an unknown state is refused")
check([x["id"] for x in c.get("/p/activities", params={"after": "2026-11-28T12:04:00.000Z"}).json()["items"]] == ["a3", "a4"], "after an ISO time: started or changed since")
check([x["id"] for x in c.get("/p/activities", params={"after": "a2"}).json()["items"]] == ["a3", "a4"], "after an id: the rows newer than it")
check([x["id"] for x in c.get("/p/activities", params={"run": "run-1"}).json()["items"]] == ["a9"], "another run's rows")
check(a["cursor"] == "2026-11-28T12:10:00.000Z", "cursor: the newest time seen")
r = c.get("/p/activities/a2")
d = r.json()
check(r.status_code == 200 and d["details"]["errors"] == ["lander dead"] and d["details"]["commands"] == ["node probes.mjs one lander"], "GET activities/{id}: full details")
check(c.get("/p/activities/a9").json()["runId"] == "run-1", "an older run's activity is found too")
check(c.get("/p/activities/nope").status_code == 404, "an unknown activity is 404")

print("task, missing")
tk = c.get("/p/task").json()
check(tk["doing"] == "fix CI" and tk["done"] == ["probe"] and tk["next"] == ["land"] and tk["notes"] == "watch the slots", "task memory from its rows")
check(tk["reread"]["everyMin"] == 20, "the 20-minute rule is shown")
check(c.get("/p/missing").json()["items"] == [], "nothing missing")
put("missing/token-github.json", {"id": "token-github", "what": "GitHub token", "kind": "token", "why": "push refused", "at": "2026-11-28T12:15:00.000Z",
                                  "notified": True, "notifiedAt": "2026-11-28T12:15:05.000Z"})
put("missing/tool-gh.json", {"id": "tool-gh", "what": "gh", "kind": "tool", "why": "not installed", "at": "2026-11-28T12:16:00.000Z", "notified": False})
m = c.get("/p/missing").json()
check([x["id"] for x in m["items"]] == ["token-github", "tool-gh"] and m["open"] == 2 and m["toNotify"] == 1, "missing things, oldest first, one still to tell")
check(m["items"][0]["notified"] == "2026-11-28T12:15:05.000Z" and m["items"][1]["notified"] == "", "notified is the time Brett was told")

print("terminal")
tr = c.get("/p/terminal", params={"after": 2}).json()
check([x["seq"] for x in tr["items"]] == [3, 4, 5] and tr["last"] == 5 and not tr["more"], "chunks after a seq, oldest first")
check(set(tr["items"][-1]) == {"seq", "stream", "text", "at"}, "a chunk is {seq, stream, text, at} (the tailer's cursor stays out)")
tr = c.get("/p/terminal", params={"limit": 2}).json()
check([x["seq"] for x in tr["items"]] == [1, 2] and tr["more"] and tr["next"] == 2 and tr["items"][0]["stream"] == "in", "paging with limit")
with c.stream("GET", "/p/terminal/stream", params={"after": 3, "once": "true"}) as r:
    body = "".join(r.iter_text())
check(r.headers["content-type"].startswith("text/event-stream"), "terminal/stream is SSE")
check("id: 4\nevent: chunk" in body and "id: 5\nevent: chunk" in body and "id: 3\n" not in body, "the stream sends the chunks after the seq, id = seq")
with c.stream("GET", "/p/terminal/stream", params={"once": "true"}, headers={"Last-Event-ID": "4"}) as r:
    body = "".join(r.iter_text())
check("id: 5\n" in body and "id: 4\n" not in body, "Last-Event-ID resumes")

print("events")
with c.stream("GET", "/p/events", params={"once": "true"}) as r:
    body = "".join(r.iter_text())
check("event: run\n" in body and "event: totals\n" in body, "events opens with the run and the totals")
snap = R.STORE.snapshot()
frames, mem = R.event_frames(None, snap)
check(len(frames) == 2, "first diff: run + totals")
frames, mem = R.event_frames(mem, R.STORE.snapshot())
check(frames == [], "nothing changed, nothing sent")
put("activities/run-2/a3.json", act(3, "pass", "fix", "restart lander", "2026-11-28T12:10:00.000Z", "2026-11-28T12:20:00.000Z", 0.3))
put("activities/run-2/a5.json", act(5, "running", "ci", "CI once", "2026-11-28T12:21:00.000Z"))
frames, mem = R.event_frames(mem, R.STORE.snapshot())
kinds = [f.split("\n")[0] for f in frames]
check(kinds == ["event: activity-closed", "event: activity-opened", "event: totals"], "a closed row, a new row and the totals")
a5 = act(5, "running", "ci", "CI once", "2026-11-28T12:21:00.000Z", ciRuns=[{"id": "1", "name": "ci", "url": "", "state": "running"}])
put("activities/run-2/a5.json", a5)
frames, mem = R.event_frames(mem, R.STORE.snapshot())
check([f.split("\n")[0] for f in frames] == ["event: activity-updated"], "new details on a running row: activity-updated")
seed(run_state="stuck")
frames, mem = R.event_frames(mem, R.STORE.snapshot())
check(frames[0].startswith("event: run\n") and '"state":"stuck"' in frames[0], "a run state move is a run event")

print("start, stop")
sent: list[str] = []
R.host_runner = lambda cmd: (sent.append(cmd), {"state": "done", "message": "ok"})[1]
seed()
r = c.post("/p/start")
check(r.status_code == 200 and "Already running" in r.json()["message"] and not sent, "start leaves a live run alone")
seed(run_state="stopped")
r = c.post("/p/start")
check(r.json()["ok"] and "systemctl start axf-pipeline-autofixer.service" in sent[-1] and "deploy/pipeline-autofixer/run.sh" in sent[-1], "start runs the unit (run.sh when it is not installed)")
r = c.post("/p/stop", json={})
j = r.json()
check(r.status_code == 200 and j["code"] == "confirmation_required" and j["confirm"] and len(sent) == 1, "stop asks for a confirm first, runs nothing")
check(c.post("/p/stop", json={"confirm": "wrong"}).json()["code"] == "confirmation_required", "a wrong token does not stop it")
r = c.post("/p/stop", json={"confirm": j["confirm"]})
check(r.json()["ok"] and "autofixer.mjs run stop" in sent[-1] and "systemctl stop" in sent[-1], "the token stops it (run recorded stopped first)")
check(sent[-1].index("run stop") < sent[-1].index("systemctl stop"), "the run is marked stopped before the unit goes, so the watchdog leaves it")
check(c.post("/p/stop", json={"confirm": j["confirm"]}).json()["code"] == "confirmation_required", "a token works once")
tok = c.post("/p/stop").json()["confirm"]
check(c.post("/p/stop", params={"token": tok}).json()["ok"], "the token as a query parameter (plugin commands, MCP, CLI)")
R.host_runner = lambda cmd: {"state": "failed", "message": "nope"}
check(c.post("/p/start").status_code == 502, "a failed host command is an error answer")
R.host_runner = None
check(c.post("/p/start").json()["message"].startswith("host commands are switched off"), "AXF_AUTOFIX_HOST=off runs nothing")

print("health@1")
for f in (DATA / "missing").glob("*.json"):
    f.unlink()


class Reg:
    def __init__(self):
        self.checks = {}
        self.cmds = []
        self.vps_run = lambda cmd: (self.cmds.append(cmd), {"state": "started", "message": "veto call"})[1]

    def register(self, check_def, owner):
        self.checks[check_def["id"]] = (check_def, owner)


reg = Reg()
plugin_services.provide("axf.health@1", reg, "systems-check")
check(R.ensure_health() and "pipeline-autofixer" in reg.checks, "registers with axf.health@1")
cdef, owner = reg.checks["pipeline-autofixer"]
check(cdef["label"] == "Pipeline autofixer" and owner == "pipeline-autofixer" and callable(cdef["autoFix"]["run"]), "label, owner and an auto fix")
seed()
check(cdef["run"]()["status"] == "ok", "live run: ok")
seed(run_state="stopped")
h = cdef["run"]()
check(h["status"] == "error" and "dead" in h["summary"] and "lander alive" in h["details"][0], "stopped with a failing probe: red")
seed(run_state="running", last_seen="2026-11-28T12:05:00.000Z")
check(cdef["run"]()["status"] == "error", "silent for 25 minutes with a failing probe: red")
put("activities/run-2/a6.json", act(6, "pass", "check", "lander alive", "2026-11-28T12:22:00.000Z", "2026-11-28T12:22:05.000Z"))
check(cdef["run"]()["status"] == "warn", "the probe passed since: dead but not red")
(DATA / "activities/run-2/a6.json").unlink()
os.environ["AXF_AUTOFIX_HOST"] = "vps"  # inside the console container: the VPS through the systems check
fx = cdef["autoFix"]["run"]()
check(fx["state"] == "started" and "systemctl restart axf-pipeline-autofixer.service" in reg.cmds[-1], "auto fix restarts it through vps_run")
seed()
put("missing/key-x.json", {"id": "key-x", "what": "X key", "kind": "key", "why": "needed for Y", "at": "2026-11-28T12:15:00.000Z"})
h = cdef["run"]()
check(h["status"] == "error" and "X key" in h["summary"], "an open missing thing: red")
n = len(reg.cmds)
check(cdef["autoFix"]["run"]()["state"] == "failed" and len(reg.cmds) == n, "a live run waiting on Brett is not restarted")
seed(run_state="passed")
(DATA / "missing/key-x.json").unlink()
check(cdef["run"]()["status"] == "ok" and c.get("/p/status").json()["totals"]["progressPct"] == 100, "passed: ok, progress 100")

print("fixer source (axf.fixer-source@1)")
seed()
os.environ["AXF_AUTOFIX_LOG_ROOT"] = "/axf"
R.provide_fixer_source()
src_ = plugin_services.get("axf.fixer-source@1").source()
check(src_["run"] == R.STORE.run()["id"] and src_["title"] == "Pipeline Autofixer", "names the current run")
check(src_["output"] == "/axf/.axf-pipeline-autofixer-run.jsonl" and src_["plan"] == "/axf/.axf-pipeline-autofixer-run.plan.jsonl",
      "points at the session's output log and the fix cycle's plan log")
n = len(reg.cmds)
st = plugin_services.get("axf.fixer-source@1").stop("test")
check(st["ok"] and len(reg.cmds) == n + 1 and "autofixer.mjs run stop" in reg.cmds[-1], "the kill switch is the plugin's own stop")

print("route descriptions")
import re  # noqa: E402
src = (HERE / "routes.py").read_text()
routes = re.findall(r'@router\.(get|post)\("([^"]+)"\)\n(?:async )?def \w+\([^)]*\)[^:]*:\n    """([^"]+)', src)
check(len(routes) == 10 and all(len(doc) > 40 for _, _, doc in routes), "every route has a description for plugin commands")

print(f"\nall {n_ok} checks passed")
