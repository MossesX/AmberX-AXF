"""The Watchdog's dead-line routes (server/dead_line_routes.py) against a scratch data folder with seeded rows: the
rule state (a dead holder and a ghost step from the last pass, the thresholds from settings.json, a stale host pass),
the cleared log newest first and paged, and the settings route's checks.

  python3 apps/console-web/plugins/watchdog/server/test_dead_line_routes.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[2] / "server"  # the console server's modules (data_store)
TMP = Path(tempfile.mkdtemp(prefix="axf-watchdog-dead-line-"))
DATA = TMP / "plugins" / "watchdog"
DATA.mkdir(parents=True)
os.environ.update(AXF_PLUGINS_DATA_DIR=str(TMP / "plugins"), AXF_STATE=str(TMP / "state.json"))
sys.path.insert(0, str(SERVER))


def iso(ago_min: float) -> str:
    return datetime.fromtimestamp(time.time() - ago_min * 60, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


# ── seeded rows: the settings, the last pass (B-0007 a dead holder, B-0003 s8 a ghost) and four cleared rows
(DATA / "settings.json").write_text(json.dumps({"watchdog.deadLine.enabled": True, "watchdog.deadLine.deadHolderMinutes": 7,
                                                "values": {"watchdog.deadLine.ghostStepMinutes": 9}}))
(DATA / "dead-line.json").write_text(json.dumps({
    "$axf": "watchdog-dead-line@1", "lastPassAt": iso(30), "lastHostPassAt": iso(30), "passes": 12,
    "active": {"buildId": "watchdog-fix-unknown-started-axf-13", "dead": True, "action": "close-landed", "reason": "failed at Running CI and no diff against main"},
    "ghosts": [{"buildId": "B-0003", "stepId": "s8", "minutesDead": 1440, "session": "B-0003--s8", "reason": "building with no tmux session and no claude process"}, "junk"],
    "pending": [{"kind": "dead-holder", "buildId": "watchdog-fix-unknown-started-axf-13", "stepId": "", "since": iso(40)}],
    "clearedCount": 4, "lastCleared": iso(31), "unreadable": [], "errors": []}))
cleared = [
    {"$axf": "watchdog-cleared@1", "at": iso(300), "kind": "ghost-step", "buildId": "B-0001", "stepId": "s2", "action": "reset-relaunch", "reason": "r1"},
    {"$axf": "watchdog-cleared@1", "at": iso(200), "kind": "dead-holder", "buildId": "B-0002", "stepId": "", "action": "step-aside", "reason": "r2"},
    {"$axf": "watchdog-cleared@1", "at": iso(100), "kind": "dead-holder", "buildId": "B-0007", "stepId": "", "action": "close-landed", "reason": "r3"},
    {"$axf": "watchdog-cleared@1", "at": iso(31), "kind": "ghost-step", "buildId": "B-0003", "stepId": "s8", "action": "reset-relaunch", "reason": "r4"},
]
(DATA / "dead-line-cleared.jsonl").write_text("\n".join(json.dumps(r) for r in cleared) + "\n{torn line\n")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("watchdog_dead_line_routes", HERE / "dead_line_routes.py")
routes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routes)  # type: ignore[union-attr]
app = FastAPI()
app.include_router(routes.router, prefix="/api/plugins/watchdog")
c = TestClient(app)
B = "/api/plugins/watchdog/dead-line"
n = 0


def ok(cond: bool, what: str) -> None:
    global n
    if not cond:
        print(f"✗ {what}")
        sys.exit(1)
    n += 1


# ── GET dead-line: the rule state from the seeded rows
r = c.get(B)
ok(r.status_code == 200, "GET dead-line answers")
s = r.json()
ok(s["enabled"] is True and s["deadHolderMinutes"] == 7 and s["ghostStepMinutes"] == 9 and s["alert"] is True, "thresholds from settings.json (flat and under values), alert by default")
ok(s["hostPassStale"] is True and 29 <= s["hostPassAgeMin"] <= 31, "a host pass 30 minutes old is stale")
ok(s["active"] == {"buildId": "watchdog-fix-unknown-started-axf-13", "dead": True, "action": "close-landed", "reason": "failed at Running CI and no diff against main"}, "the active build is a dead holder")
ok([(g["buildId"], g["stepId"], g["minutesDead"]) for g in s["ghosts"]] == [("B-0003", "s8", 1440)], "the ghost step, a junk entry dropped")
ok(s["clearedCount"] == 4 and len(s["pending"]) == 1, "counts and what is waiting")

# ── GET dead-line/cleared: newest first, paged, filtered; a torn line skipped
r = c.get(f"{B}/cleared")
ok(r.status_code == 200 and [x["buildId"] for x in r.json()["rows"]] == ["B-0003", "B-0007", "B-0002", "B-0001"], "the cleared log newest first, torn line skipped")
p = c.get(f"{B}/cleared?limit=2&offset=1").json()
ok([x["buildId"] for x in p["rows"]] == ["B-0007", "B-0002"] and p["total"] == 4 and p["next"] == 3, "paged")
ok([x["buildId"] for x in c.get(f"{B}/cleared?kind=dead-holder").json()["rows"]] == ["B-0007", "B-0002"], "filtered by kind")
ok(c.get(f"{B}/cleared?build=B-0003").json()["total"] == 1, "filtered by build")
ok(c.get(f"{B}/cleared?kind=nope").status_code == 400, "an unknown kind is 400")

# ── PUT dead-line/settings: checked, written, read back (the plugin-commands body too)
ok(c.put(f"{B}/settings", json={"ghostStepMinutes": 0}).status_code == 400, "a threshold under 1 is 400")
ok(c.put(f"{B}/settings", json={"deadHolderMinutes": 2.5}).status_code == 400, "a fraction is 400")
ok(c.put(f"{B}/settings", json={"enabled": "maybe"}).status_code == 400, "a switch is on or off")
ok(c.put(f"{B}/settings", json={"nope": 1}).status_code == 400, "an unknown key is 400")
ok(c.put(f"{B}/settings", json={}).status_code == 400, "an empty patch is 400")
r = c.put(f"{B}/settings", json={"input": {"ghostStepMinutes": 12, "watchdog.deadLine.enabled": "off"}, "by": "mcp", "reason": "test"})
ok(r.status_code == 200 and r.json()["settings"]["ghostStepMinutes"] == 12 and r.json()["settings"]["enabled"] is False, "PUT settings with the plugin-commands body")
doc = json.loads((DATA / "settings.json").read_text())
ok(doc["values"]["watchdog.deadLine.ghostStepMinutes"] == 12 and doc["watchdog.deadLine.deadHolderMinutes"] == 7 and doc["updatedBy"] == "mcp", "written into the existing document, other keys kept")
ok(c.get(B).json()["enabled"] is False, "GET dead-line reads the change")

# ── no data yet: defaults, never a 500
for f in ("settings.json", "dead-line.json", "dead-line-cleared.jsonl"):
    (DATA / f).unlink()
s = c.get(B).json()
ok(s["enabled"] is True and s["deadHolderMinutes"] == 5 and s["active"] is None and s["ghosts"] == [] and s["hostPassStale"] is True and s["lastHostPassAt"] == "", "no data: defaults, never ran")
ok(c.get(f"{B}/cleared").json()["rows"] == [], "no data: an empty log")

print(f"✓ watchdog dead-line routes: {n} checks")
