"""The lander's settings on console-control (axf.lander-settings@1, server/lander_settings.py, control-settings.json).

  python3 apps/console-web/plugins/build-orchestrator/server/test_lander_settings.py

1. control-settings.json lists exactly the lander's settings (deploy/lander/settings.mjs SPEC), with the same ranges,
   the size cap first, each owned by the lander's writer in settings-sources.
2. The console-control inventory (scripts/control-inventory.mjs) appends them last; every address is on the lander card
   of the Pipeline screen's Services view; a search for 'lander' or 'size cap' finds them.
3. Through console-control they are read and set without a browser, by the lander's own writer: a good value is saved
   in the lander's settings file, a bad one is refused with the lander's words and nothing is saved.
The lander's settings go to a temp folder; the real ones are never touched.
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
SERVER = ROOT / "apps/console-web/server"
sys.path.insert(0, str(SERVER))

TMP = Path(tempfile.mkdtemp(prefix="axf-lander-settings-api-"))
os.environ["AXF_LANDER_DIR"] = str(TMP / "lander")
os.environ.pop("AXF_LANDER_SIZE_CAP", None)

import console_control as cc  # noqa: E402
import plugin_services  # noqa: E402
import settings_sources as SS  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


def node(*args: str) -> dict:
    p = subprocess.run(["node", *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    return json.loads(p.stdout.strip().splitlines()[-1])


def main() -> None:
    ctl = json.loads((HERE.parent / "control-settings.json").read_text())
    spec = node("deploy/lander/settings.mjs", "keys", "--json")["keys"]
    base = "view:pipeline/tab:pipeline.view=services/panel:service.lander"

    # 1. the declared list is the lander's own list
    check(ctl["$axf"] == "console-control-settings@1" and ctl["service"] == "axf.lander-settings@1" and ctl["base"] == base, "control-settings.json names the service and the lander card")
    check([s["key"] for s in ctl["settings"]] == [f"lander.{k['key']}" for k in spec] and ctl["settings"][0]["key"] == "lander.sizeCapLines", "it lists every lander setting, the size cap first")
    check(all((s.get("min"), s.get("max")) == (k.get("min"), k.get("max")) for s, k in zip(ctl["settings"], spec)), "with the lander's own ranges")
    check(all(s.get("store") == "deploy/lander/settings.mjs" and s["label"] and s.get("description") for s in ctl["settings"]), "each names its one writer and says what it is")
    reg = SS.registry()
    for s in ctl["settings"]:
        own = SS.check_write(reg, s["key"], "deploy/lander/settings.mjs")
        if not (own["ok"] and own["known"] and own["owner"]["id"] == s["key"] and SS.check_write(reg, s["key"], "plugin:gate/server/routes.py")["code"] == "not_owner"):
            check(False, f"{s['key']} has its settings-sources owner")
    check(True, "every key has its settings-sources owner (deploy/lander/settings.mjs); no other store may write it")
    check(SS.check_write(reg, "enabled", "plugin:anything/else.py")["known"] is False, "the bare names stay free for other stores' own settings")

    # 2. the inventory: appended last, on the lander card, found by search
    inv = json.loads(subprocess.run(["node", "apps/console-web/scripts/control-inventory.mjs", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=180).stdout)
    lander = [s for s in inv["settings"] if s.get("service") == "axf.lander-settings@1"]
    check(len(lander) == len(spec) and inv["settings"][-len(lander):] == lander, "the inventory appends the lander settings last")
    check(all(s["address"] == f"{base}/setting:{s['key']}" and s["runs"] == "server" and s["kind"] == "setting" for s in lander), "every address is on the lander card of the Pipeline Services view")
    f = TMP / "inventory.json"
    f.write_text(json.dumps(inv))
    cc.INVENTORY_FILE = f
    cc._inventory = None
    cc._inventory_mtime = 0.0
    hits = cc.search("lander", kinds=["setting"], limit=50)
    check({s["address"] for s in lander} <= {h["address"] for h in hits}, "a search for 'lander' finds every lander setting")
    cap = cc.search("size cap", kinds=["setting"])
    check(cap and cap[0]["address"].endswith("setting:lander.sizeCapLines"), "a search for 'size cap' puts the size cap first")
    check(cc.search("required checks", kinds=["setting"])[0]["address"].endswith("lander.requiredChecks"), "'required checks' finds it too")
    for a in ("setting:lander.sizeCapLines", "lander.sizeCapLines", f"{base}/setting:lander.sizeCapLines"):
        check((cc.setting_spec(a) or {}).get("key") == "lander.sizeCapLines", f"the setting resolves from {a}")

    # 3. read and set through console-control, by the lander's own writer
    spec_mod = importlib.util.spec_from_file_location("orch_lander_settings", HERE / "lander_settings.py")
    mod = importlib.util.module_from_spec(spec_mod)
    spec_mod.loader.exec_module(mod)
    plugin_services.provide(mod.SERVICE, mod.LanderSettings(), "build-orchestrator")
    plugin_services._is_enabled = lambda folder: True  # the plugin is on
    sp = cc.setting_spec("setting:lander.sizeCapLines")
    st = cc.setting_state(sp)
    check(st["value"] == 4000 and "set" in st["can"] and st["type"] == "number", "state reads the value the lander has (the shipped 4000)")
    r = cc.set_server_setting(sp, 2500, "test")
    saved = json.loads((TMP / "lander" / "config.json").read_text())
    check(r["value"] == 2500 and saved["sizeCapLines"] == 2500 and saved["updatedBy"] == "test", "set saves it in the lander's own settings file, with who")
    check(cc.setting_state(sp)["value"] == 2500 and node("deploy/lander/settings.mjs", "get", "sizeCapLines", "--json")["value"] == 2500, "console-control and the lander's CLI read the same value back")
    cc.set_server_setting(cc.setting_spec("lander.enabled"), "off", "voice")
    check(json.loads((TMP / "lander" / "config.json").read_text())["enabled"] is False, "the on/off switch is a toggle ('off' by voice)")
    cc.set_server_setting(cc.setting_spec("lander.requiredChecks"), "tests | lint, with a comma", "mcp")
    check(json.loads((TMP / "lander" / "config.json").read_text())["requiredChecks"] == ["tests", "lint, with a comma"] and cc.setting_state(cc.setting_spec("lander.requiredChecks"))["value"] == "tests | lint, with a comma", "required checks are one line of names")
    cc.set_server_setting(cc.setting_spec("lander.mergeMethod"), "squash", "cli")
    check(json.loads((TMP / "lander" / "config.json").read_text())["mergeMethod"] == "squash", "a choice is set by its value")
    before = (TMP / "lander" / "config.json").read_text()
    for key, bad in (("lander.maxAttempts", 99), ("lander.sizeCapLines", 3), ("lander.mergeMethod", "yolo"), ("lander.flakyReruns", 2), ("lander.backoffMaxMin", 0.5)):
        try:
            cc.set_server_setting(cc.setting_spec(key), bad, "test")
            check(False, f"{key} = {bad} is refused")
        except cc.ControlError as e:
            check(bool(e.message), f"{key} = {bad} is refused ({e.code})")
    check((TMP / "lander" / "config.json").read_text() == before, "a refused value saved nothing")
    svc = mod.LanderSettings()
    check(svc.set({"sizeCapLines": 1}, "x")["ok"] is False and svc.set({}, "x")["ok"] is False, "the service refuses a key that is not a lander setting, and an empty set")

    # the lander card's form: GET /lander-settings and PUT /lander-settings, on the same writer
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(mod.router_for(lambda request: "brett"))
    c = TestClient(app)
    form = c.get("/lander-settings").json()
    check(form["ok"] and form["keys"][0]["key"] == "sizeCapLines" and form["keys"][0]["min"] < form["keys"][0]["max"] and set(form["settings"]) == {k["key"] for k in form["keys"]}, "the form reads every setting with its range, the size cap first")
    saved = c.put("/lander-settings", json={"sizeCapLines": 3100, "requiredChecks": ["A, one", "B"]})
    check(saved.status_code == 200 and saved.json()["settings"]["sizeCapLines"] == 3100 and saved.json()["settings"]["requiredChecks"] == ["A, one", "B"] and set(saved.json()["changed"]) == {"sizeCapLines", "requiredChecks"}, "a save goes through the lander's writer and answers the new values")
    check(json.loads((TMP / "lander" / "config.json").read_text())["sizeCapLines"] == 3100, "and is in the lander's own settings file")
    bad = c.put("/lander-settings", json={"sizeCapLines": 1, "maxFixes": 2})
    check(bad.status_code == 400 and "sizeCapLines" in bad.json()["detail"] and c.get("/lander-settings").json()["settings"]["sizeCapLines"] == 3100, "a refused value is a 400 with the lander's words and nothing is saved")
    check(c.put("/lander-settings", json={}).status_code == 400 and c.put("/lander-settings", json={"nope": 1}).status_code == 400, "an empty save and an unknown key are refused")
    print(f"lander settings (console-control): {n} checks passed")


if __name__ == "__main__":
    main()
