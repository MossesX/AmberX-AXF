#!/usr/bin/env python3
"""Self-test for the Asset designer's storage (server/store.py on a scratch data folder, the real framework validator).

    python3 apps/console-web/plugins/asset-designer/test_store.py

Checks save / list / get / replace / delete, the asset@1 envelope, the schema gate (an invalid asset is never
written), built-in ids refused, preview ids and access policies excluded, the size cap and path safety.
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
os.environ["AXF_ASSET_DESIGNER_DIR"] = tempfile.mkdtemp(prefix="axf-ad-store-test-")
sys.path.insert(0, str(HERE.parent.parent / "server"))
import console_context as cx  # noqa: E402

cx.set_context(ROOT=REPO)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.asset_designer_store_test", HERE / "server" / "store.py")
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("asset-designer store self-test")
if not shutil.which("node"):
    print("  - skipped (no node: the framework validator cannot run)")
    raise SystemExit(0)

data = Path(os.environ["AXF_ASSET_DESIGNER_DIR"])
builtin = json.loads(sorted((REPO / "framework" / "assets" / "color-theme").glob("*.json"))[0].read_text("utf-8"))
mine = {**builtin, "id": "my-designed-theme", "name": "My designed theme", "extra": "dropped", "tags": ["designed"]}
menu = json.loads(sorted((REPO / "framework" / "assets" / "nav-menu").glob("*.json"))[0].read_text("utf-8"))

check(c.get("/p/assets").json() == {"items": [], "count": 0, "origin": "asset-designer"}, "starts empty")
r = c.post("/p/assets", json={"asset": mine})
check(r.status_code == 200 and r.json()["created"] is True and "extra" not in r.json()["asset"] and r.json()["asset"]["data"] == builtin["data"], "saves a valid asset; unknown envelope keys dropped")
f = data / "assets" / "color-theme" / "my-designed-theme.json"
check(f.exists() and json.loads(f.read_text("utf-8"))["$axf"] == "asset@1", "stored as an asset@1 file under assets/<type>/<id>.json")
check((f.stat().st_mode & 0o777) == 0o600, "stored privately in the data folder")
check(c.post("/p/assets", json={"asset": {**mine, "name": "Again"}}).json()["created"] is False, "saving the same id again replaces it (last save wins)")
check(c.get("/p/assets/color-theme/my-designed-theme").json()["asset"]["name"] == "Again", "one asset read back")

r = c.post("/p/assets", json={"asset": builtin})
check(r.status_code == 409 and "built-in" in r.json()["detail"], "a built-in id is refused")
check(builtin["id"] in c.get("/p/builtin/color-theme").json()["ids"], "built-in ids listed")
shipped = next((json.loads(p.read_text("utf-8")) for p in sorted((REPO / "apps" / "console-web" / "plugins").glob("[!_]*/assets/toolbar/*.json"))), None)
if shipped:
    check(c.post("/p/assets", json={"asset": shipped}).status_code == 409, "an id a plugin ships is refused too")

r = c.post("/p/assets", json={"asset": {**mine, "id": "broken-theme", "data": {"scheme": "sepia"}}})
check(r.status_code == 422 and r.json()["errors"] and "not valid" in r.json()["detail"], "an invalid asset is refused with the validator's errors")
check(not (data / "assets" / "color-theme" / "broken-theme.json").exists(), "an invalid asset is never written")
check(c.post("/p/assets", json={"asset": {**mine, "type": "uac-policy"}}).status_code == 400, "access policies are not designed here")
check(c.post("/p/assets", json={"asset": {**mine, "type": "nope"}}).status_code == 400, "unknown type refused")
for bad in ("../x", "Upper", "ad-preview-color-theme", "", "a", "a" * 49, "has.dot"):
    check(c.post("/p/assets", json={"asset": {**mine, "id": bad}}).status_code == 400, f"bad id refused: {bad[:14]!r}")
check(c.post("/p/assets", json={"asset": {**mine, "$axf": "asset@2"}}).status_code == 400, "envelope version checked")
check(c.post("/p/assets", json={"asset": {**mine, "data": []}}).status_code == 400, "data must be an object")
check(c.post("/p/assets", json={}).status_code == 400, "a body without an asset is refused")
check(c.post("/p/assets", json={"asset": {**mine, "id": "big-theme", "data": {**mine["data"], "x": "y" * 500_000}}}).status_code == 413, "size cap")

check(c.post("/p/assets", json={"asset": {**menu, "id": "my-designed-menu", "name": "My menu"}}).status_code == 200, "a second type saves next to the first")
items = c.get("/p/assets").json()["items"]
check([(a["type"], a["id"]) for a in items] == [("color-theme", "my-designed-theme"), ("nav-menu", "my-designed-menu")], "listed, sorted by type then id")
check([a["id"] for a in c.get("/p/assets", params={"type": "nav-menu"}).json()["items"]] == ["my-designed-menu"], "listed by type")
check(c.get("/p/assets", params={"type": "nope"}).status_code == 400, "listing an unknown type is refused")
(data / "assets" / "nav-menu" / "stray.json").write_text("{not json", "utf-8")
(data / "assets" / "nav-menu" / "wrong-id.json").write_text(json.dumps({**menu, "id": "another-id"}), "utf-8")
check(c.get("/p/assets").json()["count"] == 2, "files that are not the asset their path names are skipped")

r = c.put("/p/assets/color-theme/my-designed-theme", json={**items[0], "name": "Renamed", "id": "other", "type": "layout"})
check(r.status_code == 200 and r.json()["asset"]["name"] == "Renamed" and r.json()["asset"]["id"] == "my-designed-theme" and r.json()["asset"]["type"] == "color-theme", "replace keeps type and id from the path")
check(c.put("/p/assets/color-theme/my-designed-theme", json={"asset": {**items[0], "name": "Wrapped"}}).json()["asset"]["name"] == "Wrapped", "replace takes {asset} too")
check(c.put("/p/assets/color-theme/my-designed-theme", json={**items[0], "data": {}}).status_code == 422 and json.loads(f.read_text("utf-8"))["name"] == "Wrapped", "an invalid replace leaves the stored asset alone")
check(c.put("/p/assets/color-theme/missing-one", json=items[0]).status_code == 404, "replacing a missing asset is 404")
check(c.get("/p/assets/color-theme/missing-one").status_code == 404, "reading a missing asset is 404")

check(c.delete("/p/assets/color-theme/my-designed-theme").json()["ok"] and not f.exists() and not f.parent.exists(), "deleted; the emptied type folder goes too")
check(c.delete("/p/assets/color-theme/my-designed-theme").status_code == 404, "deleting it twice is 404")
check(c.delete("/p/assets/color-theme/%2e%2e").status_code == 404 and c.delete("/p/assets/..%2fx/y").status_code == 404, "no path tricks")
check(all(p.resolve().is_relative_to(data.resolve()) for p in data.rglob("*")), "everything stays inside the data folder")
shutil.rmtree(data, ignore_errors=True)
print(f"all {ok} checks passed")
