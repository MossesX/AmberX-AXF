"""build-lookup@1: rows tagged 'all' are found, filtered and counted like every other row (B-3522, Dec 8 2026).

    python apps/console-web/plugins/build-orchestrator/server/test_build_lookup.py

A temp builds store holds rows of two profiles plus rows tagged 'all' (as Plan Studio 2.0 sent them). Checked:
find_build opens an 'all' row by id and by number; active_rows really applies profile, project and status; the
status table and the Active tab add the active rows their profile-bound CLI views leave out; the summary's
activeCount, the table's and the Active tab's are the same number for every filter; pipeline_build opens an 'all' row;
the archive action is handed the row's stored id when asked by number.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from importlib import import_module
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
SERVER = PLUGIN.parents[1] / "server"
sys.path.insert(0, str(SERVER))
sys.path.insert(0, str(PLUGIN.parent))

tmp = Path(tempfile.mkdtemp(prefix="build-lookup-"))
STORE = tmp / "store.json"
BUILDS = [
    {"id": "fix-forward-4ed51f192-1", "number": "B-3522", "title": "Fix forward: main is red", "status": "building", "profiles": ["all"],
     "statusAt": "2026-12-04T10:56:00Z", "pr": "1094", "steps": [{"id": "s1", "status": "building", "model": "Fable"}],
     "statusLog": [{"status": "building", "at": "2026-12-04T10:56:00Z", "by": "lander"}]},
    {"id": "d-build", "number": "B-3600", "title": "Default building", "status": "building", "profiles": ["default"], "statusAt": "2026-12-07T10:00:00Z", "steps": []},
    {"id": "f-build", "number": "B-3601", "title": "Fresh building", "status": "building", "profiles": ["fresh-dec-4"], "statusAt": "2026-12-07T11:00:00Z", "steps": []},
    {"id": "d-ci", "number": "B-3602", "title": "Default CI", "status": "running-ci", "profiles": ["default"], "statusAt": "2026-12-07T12:00:00Z", "steps": []},
    {"id": "d-pending", "number": "B-3603", "title": "Default pending", "status": "pending", "profiles": ["default"], "statusAt": "2026-12-07T09:00:00Z", "steps": []},
    {"id": "a-landed", "number": "B-3500", "title": "All landed", "status": "landed", "profiles": ["all"], "statusAt": "2026-12-01T09:00:00Z", "steps": []},
    {"id": "gone", "number": "B-3400", "title": "Deleted", "status": "building", "profiles": ["default"], "deleted": True, "steps": []},
]
STORE.write_text(json.dumps({"$axf": "builds@1", "rev": 5, "builds": BUILDS}))
os.environ.update(AXF_BUILDS_STORE=str(STORE), AXF_DATA_DIR="off", AXF_DATA_URL="off")

import build_lookup as BL  # noqa: E402
import mcp_server  # noqa: E402

srv = import_module(f"{PLUGIN.name}.server")
n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


ids = lambda rows: sorted(str(r.get("id")) for r in rows)  # noqa: E731

# ---- the one lookup
for key in ("fix-forward-4ed51f192-1", "B-3522", "b3522", "3522", "#3522"):
    row = BL.find_build(key)
    check(isinstance(row, dict) and row["id"] == "fix-forward-4ed51f192-1", f"find_build({key!r}) opens the row tagged 'all'")
check(BL.find_build("nope") is None and BL.find_build("") is None and BL.find_build("x" * 500) is None, "find_build: no row, no id, too long → None")
check(BL.find_build("gone")["deleted"] is True and BL.find_build("gone", deleted=False) is None, "find_build: deleted rows only when asked for")
check(BL.in_profile({"profiles": ["all"]}, "default") and BL.in_profile({"profiles": ["all"]}, "fresh-dec-4") and not BL.in_profile({"profiles": ["default"]}, "fresh-dec-4"),
      "in_profile: 'all' counts as every profile, the others only as themselves")

# ---- the one active query, filters really applied
check(ids(BL.active_rows()["items"]) == ["d-build", "d-ci", "f-build", "fix-forward-4ed51f192-1"], "active_rows(): every active row of the whole table, no deleted one")
check(ids(BL.active_rows(profile="default")["items"]) == ["d-build", "d-ci", "fix-forward-4ed51f192-1"], "active_rows(profile=default): its rows and the 'all' row")
check(ids(BL.active_rows(project="fresh-dec-4")["items"]) == ["f-build", "fix-forward-4ed51f192-1"], "active_rows(project=fresh-dec-4)")
check(ids(BL.active_rows(profile="default", status="building")["items"]) == ["d-build", "fix-forward-4ed51f192-1"], "active_rows(status=building) keeps only building")
check(BL.active_rows(status="pending")["total"] == 0, "active_rows(status=pending): a status that is not active matches nothing")
check(ids(BL.active_rows(profile="all")["items"]) == ids(BL.active_rows()["items"]), "active_rows(profile='all') is every profile")
check(BL.ACTIVE == mcp_server.PIPELINE_ACTIVE, "one list of active statuses: build_lookup.ACTIVE == mcp_server.PIPELINE_ACTIVE")

# ---- status table and Active tab: the CLI views see the active profile only (here: default, without the 'all' row)
CLI_ROWS = [{"id": b["id"], "status": b["status"], "done": 0, "total": 0} for b in BUILDS if b["profiles"] == ["default"] and not b.get("deleted")]
srv._node_json = lambda cmd, timeout, **kw: {"ok": True, "rev": 5, "updatedAt": "now", "profile": "default", "rows": list(CLI_ROWS)}
srv._pipeline = lambda *a, **kw: {"ok": True, "tabs": {"active": [r for r in CLI_ROWS if r["status"] in BL.ACTIVE]}}


def fresh() -> None:
    srv.readcache.invalidate("build-orchestrator:table:")
    srv.readcache.invalidate("build-lookup:active:")


fresh()
t = srv.status_table(status="building")
check(ids(t["rows"]) == ["d-build", "f-build", "fix-forward-4ed51f192-1"], "GET /table?status=building has rows, the 'all' row among them")
fresh()
t = srv.status_table(status="building", project="default")
check(t["profile"] == "default" and ids(t["rows"]) == ["d-build", "fix-forward-4ed51f192-1"], "GET /table?project=default answers that profile and really filters")
fresh()
t = srv.status_table(project="fresh-dec-4")
check(t["profile"] == "fresh-dec-4" and ids(t["rows"]) == ["f-build", "fix-forward-4ed51f192-1"], "GET /table?project=fresh-dec-4 keeps that profile's rows and the 'all' row")
extra = next(r for r in t["rows"] if r["id"] == "fix-forward-4ed51f192-1")
check(extra["number"] == "B-3522" and extra["status"] == "building" and extra["total"] == 1 and extra["source"] == "builds-store", "a row the CLI left out comes as a status-table row")

for project in ("", "default", "fresh-dec-4", "no-such"):
    fresh()
    summary = mcp_server.pipeline_status_summary(project=project)
    table = srv.status_table(project=project)
    tab = srv.pipeline_tab("active", project=project)
    want = BL.active_rows(project=project or None)["total"]
    check(summary["activeCount"] == table["activeCount"] == tab["activeCount"] == tab["total"] == want,
          f"activeCount is one number for project {project or '(any)'}: summary {summary['activeCount']}, table {table['activeCount']}, Active tab {tab['total']}")

# ---- every row the summary shows can be opened and acted on by its id
fresh()
summary = mcp_server.pipeline_status_summary(project="default")
shown = [summary["active"], *summary["alsoActive"]]
check(all(r and BL.find_build(r["id"], deleted=False) for r in shown) and "fix-forward-4ed51f192-1" in [r["id"] for r in shown],
      "every active row the summary shows is found by find_build, the 'all' row too")

# ---- pipeline_build opens an 'all' row the snapshot reader cannot place
import pipeline_api  # noqa: E402
import pipeline_status as PS  # noqa: E402

PS.read_build = lambda b: {"ok": False, "code": "not_found", "why": f'no build "{b}"'}
route = next(r for r in pipeline_api.router_for().routes if getattr(r, "path", "") == "/pipeline-build/{build}")
for key in ("fix-forward-4ed51f192-1", "B-3522"):
    out = route.endpoint(key)
    check(out["ok"] and out["build"]["id"] == "fix-forward-4ed51f192-1" and out["build"]["history"][0]["status"] == "building" and out["source"] == "builds-store",
          f"pipeline_build({key!r}) opens the row tagged 'all'")
try:
    route.endpoint("nope")
    check(False, "an id nobody has is still a 404")
except srv.HTTPException as e:
    check(e.status_code == 404, "an id nobody has is still a 404")

# ---- archive is handed the stored id, whatever was asked
check(srv._resolved_id("B-3522") == "fix-forward-4ed51f192-1" and srv._resolved_id("unknown-id") == "unknown-id", "archive / hold / delete act on the stored id of a number")

print(f"\nbuild lookup: {n} checks passed")
