#!/usr/bin/env python3
"""Self-test for the Agent cap plugin: routes through framework/cli/agent-slots.mjs on a scratch store, settings hot
reload, queue Move up / Cancel, and the systems-check probe (memory guard trips, swap in use for long).

    python3 apps/console-web/plugins/agent-slots/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
STORE = Path(tempfile.mkdtemp(prefix="axf-slots-test-"))
os.environ.update(AXF_SLOTS_DIR=str(STORE), AXF_SLOTS_TMUX="off", AXF_SLOTS_MEM_GB="8", AXF_SLOTS_SWAP_MB="0", AXF_BUILD_LIMIT_SCAN="off")
sys.path.insert(0, str(HERE.parent.parent / "server"))
import plugin_services  # noqa: E402

sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.agent_slots_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/api/plugins/agent-slots")
c = TestClient(app)
CLI = REPO / "framework" / "cli" / "agent-slots.mjs"
n = failed = 0


def ok(cond: bool, what: str) -> None:
    global n, failed
    n += 1
    if not cond:
        failed += 1
        print(f"FAIL {what}")


def cli(*args: str) -> str:
    return subprocess.run(["node", str(CLI), *args], capture_output=True, text=True, cwd=REPO, env=os.environ).stdout.strip()


owner_app = FastAPI()


@owner_app.middleware("http")
async def as_brett(request, call_next):  # what the console's auth does for Brett's own signed-in session
    request.state.axf_user = types.SimpleNamespace(admin=True, name="Brett")
    return await call_next(request)


owner_app.include_router(mod.router, prefix="/api/plugins/agent-slots")
bc = TestClient(owner_app)

ok(mod.ROOT == REPO, f"repo root found ({mod.ROOT})")
s = c.get("/api/plugins/agent-slots/status").json()
ok(s.get("cap") == 8 and s.get("used") == 0, f"defaults: 0/8, the one Builds at once value ({s})")

# Builds at once is one stored key (the VPS limit's maxBuilds): everyone reads it, only Brett's signed-in session sets it
h = c.get("/api/plugins/agent-slots/hard-limit").json()
ok(h.get("max") == 8 and h.get("canEdit") is False and "slice" in h and "limit" in h, f"limit read: 8 by default, not editable with the console token ({h})")
r = c.put("/api/plugins/agent-slots/hard-limit", json={"maxBuilds": 12})
ok(r.status_code == 403 and "Only Brett" in r.json().get("detail", ""), "console token (sessions, MCP, voice) cannot set it")
ok(c.get("/api/plugins/agent-slots/hard-limit").json().get("max") == 8, "unchanged after the refused set")

# the retired copy (maxAgents) is read-only: settings still carry it, a save never stores it
r = c.put("/api/plugins/agent-slots/settings", json={"maxAgents": 1})
ok(r.status_code == 400 and "Builds at once" in r.json().get("detail", ""), "saving only the retired maxAgents = 400 that says where the one setting is")
r = c.put("/api/plugins/agent-slots/settings", json={"maxAgents": 1, "maxHeavy": 2, "bogus": 3})
ok(r.status_code == 200 and r.json()["maxAgents"] == 8 and r.json()["maxHeavy"] == 2 and "bogus" not in r.json(), "settings saved, the retired and unknown keys dropped")
ok("maxAgents" not in json.loads((STORE / "settings.json").read_text()), "maxAgents is not in the settings file")
ok(c.put("/api/plugins/agent-slots/settings", json={"nope": 1}).status_code == 400, "nothing to save = 400")

r = bc.put("/api/plugins/agent-slots/hard-limit", json={"maxBuilds": 1, "dockerCpus": 1.5, "nope": 1})
ok(r.status_code == 200 and r.json().get("max") == 1 and r.json().get("canEdit") is True and r.json()["limit"]["setBy"] == "Brett", f"Brett sets it ({r.status_code} {r.text[:200]})")
ok(bc.put("/api/plugins/agent-slots/hard-limit", json={"nope": 1}).status_code == 400, "nothing to save = 400")
st = c.get("/api/plugins/agent-slots/status").json()
ok(json.loads(cli("settings", "--json"))["maxAgents"] == 1 and st["cap"] == 1 and st["settings"].get("hardMax") == 1, "the queue's cap is that one value at once (hot reload)")

pid = str(os.getpid())
a = json.loads(cli("enqueue", "--name", "a", "--pid", pid, "--json"))
b = json.loads(cli("enqueue", "--name", "b", "--pid", pid, "--json"))
u = json.loads(cli("enqueue", "--name", "c", "--pid", pid, "--json"))
ok(a["started"] and not b["started"] and not u["started"], "cap 1: one starts, two wait")
s = mod.status(fresh=True)
ok([q["name"] for q in s["queue"]] == ["b", "c"], f"queue in order ({[q['name'] for q in s['queue']]})")
r = c.post(f"/api/plugins/agent-slots/queue/{u['id']}/up")
ok(r.status_code == 200 and [q["name"] for q in r.json()["status"]["queue"]] == ["c", "b"], "Move up")
r = c.post(f"/api/plugins/agent-slots/queue/{b['id']}/cancel")
ok(r.status_code == 200 and [q["name"] for q in r.json()["status"]["queue"]] == ["c"], "Cancel")
ok(c.post(f"/api/plugins/agent-slots/queue/{b['id']}/cancel").status_code == 409, "cancel twice = 409")
ok(c.post("/api/plugins/agent-slots/queue/bad$id/up").status_code in (400, 404), "bad id refused")
ok(plugin_services.get("axf.agent-slots@1").status()["queued"] == 1, "capability axf.agent-slots@1")

# slot view on the live store: every slot (ordinary, then emergency), what holds each, the queue with why it waits
mod._cache["value"] = None
v = c.get("/api/plugins/agent-slots/status").json().get("view") or {}
builds = [x for x in v.get("slots", []) if x["pool"] == "builds"]
ems = [x for x in v.get("slots", []) if x["pool"] == "emergency"]
ok(len(builds) == 1 and builds[0]["state"] != "free" and builds[0]["build"] == "a" and builds[0]["key"] == "builds-1", f"view: the one slot holds a ({builds})")
ok(len(ems) == v["counts"]["emergency"]["cap"] and all(x["emergency"] and x["state"] == "free" for x in ems), f"view: every emergency slot listed, free ({ems})")
ok([q["name"] for q in v.get("queue", [])] == ["c"] and v["queue"][0]["wait"]["kind"] == "cap", f"view: c waits for a slot ({v.get('queue')})")
ok(v.get("pipeline", {}).get("stopped") is False and v["pipeline"].get("mainHold") is None, "view: pipeline running, no main hold")

# slot view route on a shaped status: clash, no account, main hold, stopped, emergency, missing fields
FAKE = {
    "cap": 2, "used": 2, "emergency": {"cap": 1, "used": 1},
    "running": [
        {"id": "r1", "name": "b1", "build": "b1", "step": "s3", "account": "acct-a", "state": "running", "startedAt": "2026-12-04T10:00:00Z"},
        {"id": "r2", "name": "b2", "state": "starting"},
        {"id": "r3", "name": "e1", "build": "e1", "step": "s1", "pool": "emergency", "state": "running"},
        {"id": "r4", "name": "old", "state": "finished"},
        "junk",
    ],
    "queue": [
        {"id": "q1", "name": "c1", "position": 1, "why": "files clash with s2 of build-x (a.ts)", "clashWith": "build-x"},
        {"id": "q2", "name": "c2", "position": 2, "why": "no account with usage left for fable (tried acct-a)"},
        {"id": "q3", "name": "c3", "position": 3, "mainHold": True},
        {"id": "q4", "name": "c4", "position": 4, "wait": {"kind": "clash"}, "why": "files clash with build-y"},
        {"id": "q5", "name": "c5"},
        {"id": "q6", "name": "e2", "pool": "emergency", "position": 1, "waitReason": "no-account", "model": "Opus"},
    ],
}
real_status = mod.status
mod.status = lambda fresh=False: FAKE
try:
    r = c.get("/api/plugins/agent-slots/status")
    v = r.json().get("view") or {}
    ok(r.status_code == 200 and r.json().get("cap") == 2, "status route keeps the engine's fields")
    sl = {x["key"]: x for x in v.get("slots", [])}
    ok(list(sl) == ["builds-1", "builds-2", "emergency-1"], f"every slot, ordinary then emergency ({list(sl)})")
    ok(sl["builds-1"]["build"] == "b1" and sl["builds-1"]["step"] == "s3" and sl["builds-1"]["account"] == "acct-a" and sl["builds-1"]["since"].startswith("2026-12-04"), "slot: build, step, account, since")
    ok(sl["builds-2"]["build"] == "b2" and sl["builds-2"]["step"] == "" and sl["builds-2"]["account"] == "", "missing fields come back empty")
    ok(sl["emergency-1"]["emergency"] and sl["emergency-1"]["build"] == "e1", "emergency slot marked")
    w = {q["name"]: q["wait"] for q in v.get("queue", [])}
    ok(w["c1"]["kind"] == "clash" and w["c1"]["clashWith"] == "build-x" and "build-x" in w["c1"]["label"], f"clash names the build ({w['c1']})")
    ok(w["c2"]["kind"] == "account" and w["c2"]["model"] == "Fable", f"no account names the model ({w['c2']})")
    ok(w["c3"]["kind"] == "main-hold", f"main hold ({w['c3']})")
    ok(w["c4"]["kind"] == "clash" and w["c4"]["clashWith"] == "build-y", f"clash build read from the text ({w['c4']})")
    ok(w["c5"]["kind"] == "cap", f"no reason, slots full = waits for a slot ({w['c5']})")
    ok(w["e2"]["kind"] == "account" and w["e2"]["model"] == "Opus" and v["queue"][-1]["emergency"], f"emergency entry, explicit reason ({w['e2']})")
    ok(v["pipeline"]["stopped"] is False, "not stopped when the status says nothing")

    FAKE.update(pipeline={"stopped": True, "by": "Brett", "reason": "fixing main"}, mainHold={"reason": "CI red", "builds": []})
    v = c.get("/api/plugins/agent-slots/status").json()["view"]
    w = {q["name"]: q["wait"] for q in v["queue"]}
    ok(v["pipeline"]["stopped"] and v["pipeline"]["by"] == "Brett" and v["pipeline"]["mainHold"]["reason"] == "CI red", f"pipeline stopped + main hold ({v['pipeline']})")
    ok(w["c5"]["kind"] == "stopped" and w["c5"]["detail"] == "fixing main" and w["c1"]["kind"] == "clash", f"stopped explains an entry with no reason of its own ({w['c5']})")

    mod.status = lambda fresh=False: {"cap": "x", "running": None, "queue": [{"id": "z"}], "stopped": True}
    v = c.get("/api/plugins/agent-slots/status").json()["view"]
    ok(v["slots"] == [] and v["queue"][0]["wait"]["kind"] == "stopped" and v["pipeline"]["stopped"], f"bare `stopped` and junk fields tolerated ({v})")
    mod.status = lambda fresh=False: {"error": "no answer"}
    ok(c.get("/api/plugins/agent-slots/status").json() == {"error": "no answer"}, "an engine error passes through")
finally:
    mod.status = real_status

# systems-check probe
base = {"used": 1, "cap": 6, "queued": 0, "memory": {"availGb": 6, "floorGb": 2}, "settings": {"guardWarnTrips": 5, "swapWarnMin": 30}, "guard": {"tripsLastHour": 0}, "swap": {"since": None, "mb": 0}}
ok(mod.health_probe(base)["status"] == "ok", "probe ok")
ok(mod.health_probe({**base, "guard": {"tripsLastHour": 7}})["status"] == "warn", "probe warns on guard trips")
ok(mod.health_probe({**base, "swap": {"since": 0, "mb": 900}}, now_ms=31 * 60000)["status"] == "warn", "probe warns on swap in use 31 min")
ok(mod.health_probe({**base, "swap": {"since": 0, "mb": 900}}, now_ms=5 * 60000)["status"] == "ok", "short swap use is fine")
ok(mod.health_probe({"error": "x"})["status"] == "unknown", "unreadable store = unknown")
ok(mod.health_probe({**base, "hard": {"max": 8, "live": None, "source": "unknown"}})["status"] == "warn", "probe warns when the hard-limit enforcer isn't reporting")
ok(mod.health_probe({**base, "hard": {"max": 8, "live": 3, "source": "snapshot"}})["status"] == "ok", "a fresh hard-limit snapshot is fine")


class Reg:
    def __init__(self) -> None:
        self.got: dict = {}

    def register(self, spec: dict, owner: str = "") -> str:
        self.got = {**spec, "owner": owner}
        return spec["id"]


reg = Reg()
plugin_services.provide("axf.health@1", reg, "systems-check")
mod._health_done = False
ok(mod.ensure_health() and reg.got.get("id") == "agent-slots-memory" and reg.got["owner"] == "agent-slots", "registers its systems-check item")
ok(reg.got["run"]()["status"] in ("ok", "warn"), "registered check runs")

print(f"agent-slots plugin: {n - failed}/{n} checks passed")
sys.exit(1 if failed else 0)
