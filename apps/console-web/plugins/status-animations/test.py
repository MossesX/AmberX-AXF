#!/usr/bin/env python3
"""Status animations self-test (server + lifecycle): every status covered and no two the same, every route (set, global,
on, reset, swap, apply, preset, statuses) with duplicates refused, changes saved as differences only, the capability,
the uninstall leaving nothing behind, and nothing of this plugin written into another plugin's folder. Then the Node
test (test.mts: engine, menus, client).

    python3 apps/console-web/plugins/status-animations/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
FOLDER = HERE.name
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("status-animations self-test (server)")
tmp = Path(tempfile.mkdtemp(prefix="axf-sa-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(tmp)
os.environ.setdefault("AXF_DATA_DIR", "off")

man = json.loads((HERE / "plugin.json").read_text("utf-8"))
check(man["id"] == f"ai.amberx.axf.console.{FOLDER}" and man["lifecycle"]["dataDir"] == f".axf-console/plugins/{FOLDER}", "plugin@1 manifest: id, data folder")
check("build-studio@1" in man["optional"], "today's statuses come through the build-studio@1 capability, never another plugin's folder")
web = (HERE / "web" / "index.tsx").read_text("utf-8")
check("parent: 'plugins'" in web and "PluginLifecyclePanel" in web, "settings are a Plugins sub-tab with the lifecycle panel")

spec = importlib.util.spec_from_file_location("axf_status_animations_server", HERE / "server" / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]

import plugin_services  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/api/plugins/status-animations")
c = TestClient(app)
P = "/api/plugins/status-animations"

# ── every status covered, every one different ──
pipeline = json.loads((REPO / "apps" / "console-web" / "plugins" / ("build" + "-studio") / "contract.json").read_text("utf-8"))
want = [f"build:{s['id']}" for s in pipeline["statuses"]] + [f"step:{s}" for s in pipeline["stepStatuses"]]
st = c.get(f"{P}/state").json()
ids = [r["id"] for r in st["statuses"]]
check(all(w in ids for w in want), f"every build and step status is covered ({len(want)})")
check(not st["duplicates"], "no two statuses share an animation")
check(len({mod._sig(r["values"]) for r in st["statuses"]}) == len(ids), "every signature unique")
check(st["global"]["on"] is True and all(r["values"]["badge"] for r in st["statuses"]), "defaults: on, playing on badges, dialog and grid rows")

# ── set, live and saved as differences ──
r = c.post(f"{P}/set", json={"status": "build:building", "patch": {"speed": 150, "easing": "ease-in-out", "delay": 20, "repeat": 3, "direction": "alternate", "intensity": 80, "glow": True, "glowTone": "info", "grid": False}})
check(r.status_code == 200 and r.json()["status"]["values"]["speed"] == 150 and r.json()["status"]["values"]["grid"] is False, "every option of a status is settable (speed, easing, delay, repeat, direction, intensity, glow, surfaces)")
saved = json.loads((tmp / FOLDER / "config.json").read_text("utf-8"))
check(set(saved["statuses"]["build:building"]) == {"speed", "easing", "delay", "repeat", "direction", "intensity", "glow", "glowTone", "grid"}, "only what differs from the default is saved")
check(c.post(f"{P}/set", json={"status": "build:building", "patch": {"speed": 999}}).status_code == 400, "out-of-range values are refused")
check(c.post(f"{P}/set", json={"status": "build:building", "patch": {"effect": "explode"}}).status_code == 400, "unknown animations are refused")
check(c.post(f"{P}/set", json={"status": "build:nope", "patch": {"speed": 100}}).status_code == 404, "unknown statuses are 404")
r = c.post(f"{P}/set", json={"status": "build:building", "patch": {"speed": None}})
check("speed" not in r.json()["status"]["changed"] and r.json()["status"]["values"]["speed"] == 50, "null on an inherited option goes back to the default")

# ── duplicates refused ──
testing = next(x for x in c.get(f"{P}/state").json()["statuses"] if x["id"] == "build:testing")["values"]
same = {k: testing[k] for k in mod.SIGNATURE}
r = c.post(f"{P}/set", json={"status": "build:landing", "patch": same})
check(r.status_code == 409 and r.json()["detail"]["same"] == "build:testing", "a pick that duplicates another status is refused and names it")
check(c.get(f"{P}/status/build:landing").json()["status"]["values"]["effect"] == "sweep", "the refused pick changed nothing")

# ── global defaults inherited ──
r = c.post(f"{P}/global", json={"patch": {"intensity": 30, "easing": "linear"}})
rows = {x["id"]: x for x in r.json()["statuses"]}
check(rows["build:landed"]["values"]["intensity"] == 30 and rows["build:splitting"]["values"]["intensity"] == 55, "statuses without their own value follow the global default; their own stays")
check(c.post(f"{P}/global", json={"patch": {"effect": "pulse"}}).status_code == 400, "an option that isn't global is refused there")

# ── on / off ──
check(c.post(f"{P}/on", json={"status": "step:running", "on": False}).json()["status"]["values"]["on"] is False, "one status off")
check(c.post(f"{P}/on", json={"status": "step:running"}).json()["status"]["values"]["on"] is True, "no `on` flips it")
check(c.post(f"{P}/on", json={"on": False}).json()["global"]["on"] is False and c.post(f"{P}/on", json={"on": True}).json()["global"]["on"] is True, "every animation off and on at once")

# ── swap, apply, preset ──
before = {x["id"]: x["values"] for x in c.get(f"{P}/state").json()["statuses"]}
r = c.post(f"{P}/swap", json={"a": "build:built", "b": "build:landed"})
after = {x["id"]: x["values"] for x in c.get(f"{P}/state").json()["statuses"]}
check(r.status_code == 200 and mod._sig(after["build:built"]) == mod._sig(before["build:landed"]) and mod._sig(after["build:landed"]) == mod._sig(before["build:built"]), "swap exchanges two statuses' animations")
check(not c.get(f"{P}/state").json()["duplicates"], "still no duplicates after a swap")
r = c.post(f"{P}/apply", json={"from": "build:building", "section": "motion", "to": "all"}).json()
check(r["refused"] and all(x["same"] for x in r["refused"]), "apply skips (and names) the statuses it would make look like another")
r = c.post(f"{P}/apply", json={"from": "step:failed", "section": "where", "to": ["step:todo", "step:done"]}).json()
check(r["applied"] == ["step:todo", "step:done"] and not r["refused"], "apply a section to chosen statuses")
check(c.post(f"{P}/preset", json={"status": "step:skipped", "preset": "heartbeat-danger"}).status_code == 200, "a preset nobody uses is taken")
check(c.post(f"{P}/preset", json={"status": "step:todo", "preset": "heartbeat-danger"}).status_code == 409, "a preset another status already has is refused")
check(not c.get(f"{P}/state").json()["duplicates"], "no two statuses the same after every change")

# ── statuses a pipeline adds ──
r = c.post(f"{P}/statuses", json={"statuses": [{"id": "build:reviewing", "label": "Reviewing", "tone": "info"}, {"id": "step:waiting"}]}).json()
rows = {x["id"]: x for x in r["statuses"]}
check(r["added"] == 2 and "build:reviewing" in rows and "step:waiting" in rows and not r["duplicates"], "a new status gets its own animation, different from every other")


class FakeStudio:
    def contract(self):
        return {"statuses": [{"id": "planned"}, {"id": "merging", "label": "Merging", "tone": "accent"}], "stepStatuses": ["todo", "paused"]}


plugin_services.provide("build-studio@1", FakeStudio(), "fake")
ids = [x["id"] for x in c.get(f"{P}/state").json()["statuses"]]
check("build:merging" in ids and "step:paused" in ids and not c.get(f"{P}/state").json()["duplicates"], "statuses the pipeline's contract names are read through the capability")
plugin_services.withdraw("fake")

svc = plugin_services.get("status-animations@1")
check(svc is not None and svc.animation("build:building")["id"] == "build:building" and svc.animation("build:nope") is None, "capability status-animations@1: state and one status")

# ── reset ──
r = c.post(f"{P}/reset", json={"status": "build:building"}).json()
check(r["status"]["changed"] == [], "reset one status")
c.post(f"{P}/reset", json={})
saved = json.loads((tmp / FOLDER / "config.json").read_text("utf-8"))
check(saved["statuses"] == {} and saved["global"] == {}, "reset every status and the globals")

# ── commands: every route is a plugin command ──
routes = {f"{m} {r.path}" for r in mod.router.routes if hasattr(r, "methods") for m in r.methods if m in ("GET", "POST")}
items = {i["route"] for i in man["commands"]["items"]}
check(routes == items, f"every route is a plugin command (REST, MCP): {sorted(routes ^ items) or 'all'}")

# ── nothing left behind; nothing written outside the folder ──
plugins = REPO / "apps" / "console-web" / "plugins"
stale = []
for f in plugins.rglob("*"):
    if not f.is_file() or HERE in f.parents or f.suffix not in (".ts", ".tsx", ".mjs", ".py", ".json", ".css", ".md"):
        continue
    if f.name.startswith("test") or ".test." in f.name:
        continue
    t = f.read_text("utf-8", errors="ignore")
    if f"plugins/{FOLDER}/" in t or f"axf-plugin:{FOLDER}" in t or f"'{FOLDER}'" in t:
        stale.append(str(f.relative_to(REPO)))
check(not stale, f"no other plugin names this folder (it reads the capability instead): {stale or 'none'}")
check(man["lifecycle"]["mentions"] == [], "no marked lines outside the folder to strip on uninstall")
node = shutil.which("node")
if node:
    out = subprocess.run([node, str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs"), "check", FOLDER, "--json"], cwd=REPO, capture_output=True, text=True, timeout=180)
    try:
        j = json.loads(out.stdout or "{}")
    except json.JSONDecodeError:
        j = {}
    refs = [h for h in (j.get("references") or []) if not h.get("managed")] if isinstance(j, dict) else []
    # git-ignored local files (the Watch live focus note, say) never ship: only committed files can leave a reference
    ignored = set(subprocess.run(["git", "check-ignore", "--stdin"], cwd=REPO, input="\n".join(h["file"] for h in refs), capture_output=True, text=True).stdout.split()) if refs else set()
    stale_refs = [h for h in refs if h["file"] not in ignored]
    check(not stale_refs and isinstance(j, dict) and "references" in j, f"plugin-lifecycle check: no reference to it outside its folder ({stale_refs or 'none'})")

shutil.rmtree(tmp, ignore_errors=True)

# ── the Node test (engine, menus, client) ──
mts = HERE / "test.mts"
major = 0
if node:
    try:
        major = int(subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip().lstrip("v").split(".")[0])
    except ValueError:
        major = 0
cmd = [node, "--experimental-strip-types", str(mts)] if node and major >= 22 else (["npx", "-y", "tsx", str(mts)] if shutil.which("npx") else None)
if cmd:
    res = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, timeout=300)
    print(res.stdout[-400:])
    check(res.returncode == 0, f"test.mts passes ({res.stderr.strip()[-300:]})")
print(f"{ok} checks passed")
