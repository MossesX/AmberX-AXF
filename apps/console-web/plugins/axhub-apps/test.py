#!/usr/bin/env python3
"""Apps page self-test: the catalog read (newest first, bad rows left out), the download ticket (only a build the
catalog lists, ends after its time, never a path outside the catalog), the device download route (APK media type, as
an attachment, no console token needed), the page's wiring, and that uninstalling leaves nothing behind.

    python3 apps/console-web/plugins/axhub-apps/test.py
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
DATA = Path(tempfile.mkdtemp(prefix="axf-apps-page-"))
os.environ["AXF_APP_CATALOG"] = str(DATA / "catalog")
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
n = 0


def check(cond, msg):
    global n
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    n += 1
    print(f"  ✓ {msg}")


def build(project, version, num, at, body=b"apk"):
    name = f"{project}-{version}-b{num}.apk"
    d = DATA / "catalog" / "apks" / project
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_bytes(body)
    return {"version": version, "build": num, "versionCode": num, "file": f"apks/{project}/{name}", "size": len(body), "sha256": "a" * 64, "builtAt": at, "commit": "abc1234"}


old = [build("alpha-app", "0.1.0", 10, "2026-11-01T00:00:00Z")]
new = [build("phone-connect", "0.4.0", 4382, "2026-12-20T20:29:43Z", b"PK-new"), build("phone-connect", "0.3.0", 4364, "2026-12-20T07:00:00Z"),
       build("phone-connect", "0.3.0", 4248, "2026-12-11T17:00:00Z")]
(DATA / "secret.apk").write_bytes(b"outside")
catalog = {"$axf": "app-catalog@1", "updatedAt": "2026-12-20T20:33:52Z", "apps": [
    {"project": "alpha-app", "name": "Alpha", "platform": "android", "appId": "ai.amberx.alpha", "versions": old, "latest": old[0]},
    {"project": "phone-connect", "name": "Phone Connect", "platform": "android", "appId": "ai.amberx.pc", "versions": list(reversed(new)), "latest": new[0]},
    {"project": "bad-app", "name": "Bad", "versions": [{"version": "1", "build": 1, "file": "apks/bad-app/../../secret.apk", "size": 1}]},
    {"project": "Not A Project", "name": "x", "versions": old},
]}
(DATA / "catalog" / "catalog.json").write_text(json.dumps(catalog), "utf-8")

print("apps page self-test")
man = json.loads((HERE / "plugin.json").read_text("utf-8"))
check(man["id"] == f"ai.amberx.axf.console.{FOLDER}" and man["lifecycle"]["dataDir"] == f".axf-console/plugins/{FOLDER}", "plugin@1 manifest: id, data folder")
check(man.get("deviceRoutes") is True and man.get("wallUsers") is not True, "the download address is a device route; the catalog and tickets stay with the console token or a wall admin")
check({"view:axhub-apps", "action:axhub-apps.open", "action:axhub-apps.refresh", "action:axhub-apps.download"} <= set(man["provides"]), "the page and its three actions are declared")
check({c["route"] for c in man["commands"]["items"]} == {"GET /catalog", "POST /ticket"}, "both routes are commands (voice, REST, MCP)")

spec = importlib.util.spec_from_file_location("axf_apps_page_server", HERE / "server" / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
app.include_router(mod.device_router, prefix="/p/device")
c = TestClient(app)

cat = c.get("/p/catalog").json()
check(cat["ok"] and cat["enabled"] and cat["updatedAt"] == "2026-12-20T20:33:52Z", "the catalog is read from the console's catalog folder")
check([a["project"] for a in cat["apps"]] == ["phone-connect", "alpha-app"], "apps come newest build first; an app with a bad name or a file outside its folder is left out")
pc = cat["apps"][0]
check(pc["name"] == "Phone Connect" and pc["latest"]["version"] == "0.4.0" and pc["latest"]["build"] == 4382 and pc["latest"]["builtAt"] == "2026-12-20T20:29:43Z",
      "each app carries its name, version, build number and build time")
check([b["build"] for b in pc["earlier"]] == [4364, 4248] and pc["latest"]["file"] == "phone-connect-0.4.0-b4382.apk", "earlier builds follow, newest first, without the latest twice")

r = c.post("/p/ticket", json={"project": "phone-connect"})
t = r.json()
check(r.status_code == 200 and t["file"] == "phone-connect-0.4.0-b4382.apk" and t["url"].startswith(f"/api/plugins/{FOLDER}/device/download/") and t["url"].endswith(".apk"),
      "a ticket with no file is for the app's latest build, at this plugin's device address")
path = "/p/device" + t["url"].split("/device", 1)[1]
d = c.get(path)
check(d.status_code == 200 and d.content == b"PK-new", "the ticket address answers the APK itself, with no console token")
check(d.headers["content-type"] == "application/vnd.android.package-archive" and "attachment" in d.headers["content-disposition"]
      and "phone-connect-0.4.0-b4382.apk" in d.headers["content-disposition"], "as an Android package download (the phone's installer opens it)")
check(c.get(path).status_code == 200, "the same address answers again while it lasts (a phone download that resumes)")
r = c.post("/p/ticket", json={"project": "phone-connect", "file": "phone-connect-0.3.0-b4248.apk"})
check(r.status_code == 200 and c.get("/p/device" + r.json()["url"].split("/device", 1)[1]).content == b"apk", "an earlier build downloads by its file name")

tk = t["url"].split("/")[-2]
check(c.get(f"/p/device/download/{tk}/phone-connect-0.3.0-b4364.apk").status_code == 403, "a ticket opens only the file it was made for")
check(c.get("/p/device/download/" + "x" * 32 + "/phone-connect-0.4.0-b4382.apk").json()["error"]["code"] == "denied", "an unknown ticket is refused with a wire error")
for body in ({"project": "phone-connect", "file": "../../secret.apk"}, {"project": "phone-connect", "file": "alpha-app-0.1.0-b10.apk"},
             {"project": "bad-app"}, {"project": "../catalog"}, {"project": "nope"}):
    check(c.post("/p/ticket", json=body).status_code == 404, f"no ticket for {body}")
check(c.post("/p/ticket", content=b"[]", headers={"content-type": "application/json"}).status_code == 400, "a ticket needs {project}")
with mod._lock:
    mod._tickets[tk] = (0.0, *mod._tickets[tk][1:])
check(c.get(path).status_code == 403 and tk not in mod._tickets, "a ticket stops working when its time is up")
(DATA / "catalog" / "apks" / "alpha-app" / "alpha-app-0.1.0-b10.apk").unlink()
r = c.post("/p/ticket", json={"project": "alpha-app"})
check(r.status_code == 404, "a build whose file is gone gets no ticket")
h = c.post("/p/device/hello", json={})
check(h.status_code == 403 and h.json()["error"]["code"] == "denied", "a device token gets a wire error from the hello, never a bare 401")
os.environ["AXF_APP_CATALOG"] = "off"
off = c.get("/p/catalog").json()
check(off["enabled"] is False and off["apps"] == [], "a console with no catalog folder says so")
os.environ["AXF_APP_CATALOG"] = str(DATA / "catalog")

print("the page")
web = {f.name: f.read_text("utf-8") for f in (HERE / "web").glob("*.ts*")}
check(all("hubPages" not in s and "appsUrl" not in s and "loginUrl" not in s for s in web.values()), "the page needs nothing from the hub's pages or its web addresses")
check("window.open" not in web["Apps.tsx"] and "startDownload(app.project, b.file)" in web["Apps.tsx"], "Download asks the console for the file, never opens the hub")
check("window.location.assign(j.url)" in web["catalog.ts"] and "/device/download/" in web["catalog.ts"], "the download is a plain navigation to the console's own ticket address")
check("<button" not in web["Apps.tsx"] and "style=" not in web["Apps.tsx"], "framework controls only, no hand-styled parts")
for a in ("axhub-apps.open", "axhub-apps.refresh", "axhub-apps.download"):
    check(f"rt.actions.register('{a}'" in web["index.tsx"], f"action {a} is registered")
check("action: 'nav:axhub-apps'" in web["menu.ts"] and "path: ['axhub']" not in web["menu.ts"], "the Apps menu opens the page; no entry is left in the axHub submenu")
helps = {e["target"] for e in json.loads((HERE / "help.json").read_text("utf-8"))["data"]["entries"]}
check({"view:axhub-apps", "refresh", "download", "earlier-builds"} <= helps and "hub-page" not in helps, "help covers the page's buttons and nothing that is gone")

print("uninstall leaves nothing behind")
scratch = DATA / "repo"
plug = scratch / "apps" / "console-web" / "plugins"
plug.mkdir(parents=True)
shutil.copytree(HERE, plug / FOLDER, ignore=shutil.ignore_patterns("__pycache__"))
marker = f"<!-- axf-plugin:{FOLDER} -->"
(plug / "README.md").write_text(f"# Console plugins\n\n- `other` — stays.\n- `{FOLDER}` — the Apps page. {marker}\n", "utf-8")
env = {**os.environ, "AXF_ROOT": str(scratch), "AXF_STATE": str(scratch / ".axf-console" / "state.json"), "AXF_PLUGINS_DATA_DIR": str(DATA / "plugins"), "AXF_DATA_DIR": "off"}
lc = [shutil.which("node") or "node", str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs")]
r = subprocess.run([*lc, "uninstall", FOLDER, "--all", "--no-backup"], capture_output=True, text=True, env=env)
check(r.returncode == 0, f"uninstall --all runs ({(r.stdout + r.stderr).strip()[-300:]})")
check(not (plug / FOLDER).exists(), "the plugin's folder is gone (page, menu and nav entries, actions, commands, routes, help, settings asset all live in it)")
readme = (plug / "README.md").read_text("utf-8")
check(FOLDER not in readme and "`other`" in readme, "its marked line left the plugins README; other lines stay")
left = [str(p) for p in scratch.rglob("*") if p.is_file() and FOLDER in p.read_text("utf-8", "ignore")]
check(not left, f"nothing in the checkout names the plugin any more {left}")
r = subprocess.run([*lc, "check", FOLDER, "--after-uninstall"], capture_output=True, text=True, env=env)
check(r.returncode == 0, f"plugin-lifecycle check --after-uninstall passes ({(r.stdout + r.stderr).strip()[-300:]})")

shutil.rmtree(DATA, ignore_errors=True)
print(f"apps page: {n} checks passed")
