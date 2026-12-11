#!/usr/bin/env python3
"""Self-test for the Features viewer server part: reads rows of the features table (features@1, namespace `features`).

    python3 apps/console-web/plugins/features-viewer/test.py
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
TMP = Path(tempfile.mkdtemp(prefix="axf-features-viewer-test-"))
os.environ["AXF_DATA_STORE_DIR"] = str(TMP / "data-store")  # no mode.json: every namespace is local
os.environ["AXF_FEATURES_DIR"] = str(TMP / "features")

sys.path.insert(0, str(HERE.parent.parent / "server"))  # the plugin imports the console server's data_store (data-store@1)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.features_viewer_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/api/plugins/features-viewer")
c = TestClient(app)
P = "/api/plugins/features-viewer"
n = 0


def ok(cond: bool, what: str) -> None:
    global n
    if not cond:
        print(f"✗ {what}")
        sys.exit(1)
    n += 1


# 1. no folder: an empty table, marked unavailable, never an error
r = c.get(f"{P}/features").json()
ok(r["features"] == [] and r["total"] == 0 and r["available"] is False, "no namespace folder is an empty, unavailable table")

# 2. rows: one per file, normalised the way framework/core/features.mjs reads them
D = TMP / "features"
D.mkdir(parents=True)
rows = {
    "datagrid": {"$axf": "features@1", "id": "datagrid", "title": "Data grid", "status": "built", "kind": "catalog", "area": "controls", "wave": 2},
    "voice-notes": {"$axf": "features@1", "id": "voice-notes", "title": "Voice notes", "status": "partial", "kind": "catalog", "plugin": "voice-notes"},
    "veto-alarm": {"$axf": "features@1", "id": "veto-alarm", "title": "Veto notice alarm", "status": "shipped", "kind": "shipped", "build": "veto", "pr": 397},
    "odd": {"title": "Odd row", "status": "weird", "kind": "?"},
}
for fid, doc in rows.items():
    (D / f"{fid}.json").write_text(json.dumps(doc), "utf-8")
(D / "broken.json").write_text("{not json", "utf-8")
(D / "notes.txt").write_text("not a row", "utf-8")

r = c.get(f"{P}/features?fresh=1").json()
ok(r["available"] is True and r["total"] == 4, "every row file is a row; a broken or non-json file is skipped")
ok([x["title"] for x in r["features"]] == ["Data grid", "Odd row", "Veto notice alarm", "Voice notes"], "rows come sorted by title")
odd = next(x for x in r["features"] if x["id"] == "odd")
ok(odd["status"] == "planned" and odd["kind"] == "manual", "an unknown status reads as planned, an unknown kind as manual")
ok(r["byStatus"] == {"built": 1, "partial": 1, "placeholder": 0, "planned": 1, "shipped": 1}, "counts per status")

# 3. search and status filter
r = c.get(f"{P}/features", params={"q": "voice"}).json()
ok([x["id"] for x in r["features"]] == ["voice-notes"], "search matches the title and the plugin")
r = c.get(f"{P}/features", params={"q": "#397"}).json()
ok([x["id"] for x in r["features"]] == ["veto-alarm"], "search finds a row by its PR")
r = c.get(f"{P}/features", params={"status": "built"}).json()
ok([x["id"] for x in r["features"]] == ["datagrid"] and r["total"] == 4 and r["count"] == 1, "the status filter cuts the rows, not the total")
r = c.get(f"{P}/features", params={"q": "o", "status": "shipped"}).json()
ok(r["byStatus"]["partial"] == 1 and r["count"] == 1, "status counts follow the search, not the status filter")
ok(c.get(f"{P}/features", params={"status": "nope"}).status_code == 400, "an unknown status is refused")

# 4. one row, the summary
r = c.get(f"{P}/features/veto-alarm").json()
ok(r["feature"]["build"] == "veto" and r["feature"]["pr"] == 397, "one row, whole")
ok(c.get(f"{P}/features/missing").status_code == 404, "a missing row is 404")
s = c.get(f"{P}/summary").json()
ok(s["total"] == 4 and s["byKind"] == {"catalog": 2, "shipped": 1, "manual": 1}, "summary counts per kind")

print(f"✓ features-viewer server: {n} checks")
