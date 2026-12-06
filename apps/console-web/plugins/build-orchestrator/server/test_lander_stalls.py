"""Lander stalls API (lander-stalls@1, server/lander_stalls.py).

  python3 apps/console-web/plugins/build-orchestrator/server/test_lander_stalls.py

1. No namespace (no folder) and an empty one answer an empty list, never an error.
2. Rows from lander/stalls/<build>.json (and a shared stalls.json) list newest first, filter by build and state.
3. GET /lander/stalls/{build} answers one row; an unknown build is a 404, a bad id a 400.
4. POST /lander/stalls/{build}/clear needs confirm: true, then records who and when and state cleared on disk.
5. plugin commands read the three routes statically, each with a description.
The lander's data goes to a temp folder; the real one is never touched.
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))
TMP = Path(tempfile.mkdtemp(prefix="axf-lander-stalls-"))
os.environ["AXF_LANDER_DIR"] = str(TMP / "lander")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("lander_stalls", HERE / "lander_stalls.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"FAIL: {name}")
    n += 1


def main() -> None:
    app = FastAPI()
    app.include_router(mod.router_for(lambda request: "brett"))
    c = TestClient(app)

    r = c.get("/lander/stalls")
    check(r.status_code == 200 and r.json()["stalls"] == [] and r.json()["total"] == 0, "no namespace is an empty list")
    (TMP / "lander" / "stalls").mkdir(parents=True)
    check(c.get("/lander/stalls").json()["stalls"] == [], "an empty namespace is an empty list")
    check(c.get("/lander/stalls", params={"build": "B-0006"}).json()["stalls"] == [], "a build filter on nothing is an empty list")

    line = "fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only"
    (TMP / "lander" / "stalls" / "x-gallery.json").write_text(json.dumps({"build": "x-gallery", "line": line, "passes": 12, "since": "2026-12-06T01:16:00Z",
                                                                          "lastSeenAt": "2026-12-06T01:28:00Z", "state": "open", "action": "merge-main", "alertedAt": "2026-12-06T01:21:00Z"}))
    (TMP / "lander" / "stalls" / "broken.json").write_text("{not json")
    (TMP / "lander" / "stalls.json").write_text(json.dumps({"rows": [{"build": "older", "line": "waiting", "passes": "5", "lastSeenAt": "2026-12-01T00:00:00Z", "clearedAt": "2026-12-01T01:00:00Z", "clearedBy": "console:brett"}]}))

    rows = c.get("/lander/stalls").json()
    check([x["build"] for x in rows["stalls"]] == ["x-gallery", "older"] and rows["open"] == 1, "rows list newest first; an unreadable file is skipped")
    check(set(rows["stalls"][0]) == set(mod.FIELDS) and rows["stalls"][1]["passes"] == 5 and rows["stalls"][1]["state"] == "cleared", "every row has every field, passes a number, state worked out")
    check([x["build"] for x in c.get("/lander/stalls", params={"build": "x-gallery"}).json()["stalls"]] == ["x-gallery"], "?build= cuts to one build")
    check([x["build"] for x in c.get("/lander/stalls", params={"state": "cleared"}).json()["stalls"]] == ["older"], "?state= filters")
    check(c.get("/lander/stalls", params={"state": "nope"}).status_code == 400 and c.get("/lander/stalls", params={"build": "../x"}).status_code == 400, "a bad filter is a 400")

    one = c.get("/lander/stalls/x-gallery")
    check(one.status_code == 200 and one.json()["stall"]["line"] == line and one.json()["stall"]["passes"] == 12, "one build's stall")
    check(c.get("/lander/stalls/nobody").status_code == 404, "no stall is a 404")

    check(c.post("/lander/stalls/x-gallery/clear", json={}).status_code == 409 and c.post("/lander/stalls/x-gallery/clear").status_code == 409, "clear needs confirm")
    check(json.loads((TMP / "lander" / "stalls" / "x-gallery.json").read_text())["state"] == "open", "a refused clear changes nothing")
    done = c.post("/lander/stalls/x-gallery/clear", json={"confirm": True, "why": "merged main by hand"})
    disk = json.loads((TMP / "lander" / "stalls" / "x-gallery.json").read_text())
    check(done.status_code == 200 and done.json()["stall"]["state"] == "cleared" and done.json()["stall"]["clearedBy"] == "console:brett" and done.json()["stall"]["clearedAt"], "clear answers the cleared row with who and when")
    check(disk["state"] == "cleared" and disk["clearedBy"] == "console:brett" and disk["clearedWhy"] == "merged main by hand" and disk["action"] == "merge-main", "and it is on disk, the rest of the record kept")
    check(c.post("/lander/stalls/nobody/clear", json={"confirm": True}).status_code == 404, "clearing no stall is a 404")
    c.post("/lander/stalls/older/clear", json={"confirm": True})
    shared = json.loads((TMP / "lander" / "stalls.json").read_text())
    check(shared["rows"][0]["clearedBy"] == "console:brett" and shared["rows"][0]["state"] == "cleared", "a row of the shared list is cleared in place")

    # plugin commands read the routes from this file (framework/core/engines/plugin-commands.mjs scanPythonRoutes)
    js = ("import { readFileSync } from 'node:fs'; import { scanPythonRoutes } from './framework/core/engines/plugin-commands.mjs';"
          f"console.log(JSON.stringify(scanPythonRoutes(readFileSync({json.dumps(str(HERE / 'lander_stalls.py'))}, 'utf8'), 'server/lander_stalls.py')));")
    p = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, timeout=60)
    scan = json.loads(p.stdout)
    got = {f"{x['method']} {x['path']}": x for x in scan["routes"]}
    check(not scan["unread"] and set(got) == {"GET /lander/stalls", "GET /lander/stalls/{build}", "POST /lander/stalls/{build}/clear"}, "plugin commands read all three routes")
    check(all(x["doc"] for x in got.values()) and got["POST /lander/stalls/{build}/clear"]["body"] and {q["name"] for q in got["GET /lander/stalls"]["params"]} == {"build", "state"}, "each with a description, the clear with a body, the list with its filters")
    print(f"lander stalls: {n} checks passed")


if __name__ == "__main__":
    main()
