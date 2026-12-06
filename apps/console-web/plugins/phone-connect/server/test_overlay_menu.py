"""Overlay menu API (overlay-menu@1, server/overlay_menu.py).

  python3 apps/console-web/plugins/phone-connect/server/test_overlay_menu.py

1. The Python port answers the contract's fixture (framework/spec/fixtures/overlay-menu.json): settings, settings
   errors, states, state errors.
2. GET overlay-menu lists the four items with live state; settings read, change (nested and flat keys) and refuse bad
   values; capabilities carries the plain call-record statement.
3. POST overlay-menu/state takes a report only from a paired phone's device token, on the console address and on the
   device address; a bad report is `validation`.
4. POST overlay-menu/command queues overlay.* on the phone-connect queue: the phone collects it on its long poll and
   its answer updates the live state; unknown commands, bad and forbidden arguments, an unpaired phone, a phone without
   the menu and an offline phone ("Phone offline: …") are each refused; a recorder start needs a confirm (Brett's own
   console, or an approvalId).
5. The routes are read statically by plugin commands, each with a description.
Data goes to a temp folder. The contract snapshot is read from AXF_OVERLAY_MENU_SNAPSHOT / AXF_OVERLAY_MENU_FIXTURE or
the repo; on a branch that does not have the snapshot yet the test says so and passes.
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
ROOT = HERE.parents[4]
SNAPSHOT = Path(os.environ.get("AXF_OVERLAY_MENU_SNAPSHOT") or ROOT / "framework/schemas/overlay-menu.json")
FIXTURE = Path(os.environ.get("AXF_OVERLAY_MENU_FIXTURE") or ROOT / "framework/spec/fixtures/overlay-menu.json")
if not SNAPSHOT.exists():
    print(f"overlay-menu: skipped, the contract snapshot is not on this branch yet ({SNAPSHOT.relative_to(ROOT) if SNAPSHOT.is_relative_to(ROOT) else SNAPSHOT})")
    sys.exit(0)

sys.path.insert(0, str(ROOT / "apps/console-web/server"))
TMP = Path(tempfile.mkdtemp(prefix="axf-overlay-menu-"))
os.environ["AXF_STATE"] = str(TMP / "state.json")
os.environ["AXF_PLUGINS_DATA_DIR"] = str(TMP / "plugins")
os.environ.setdefault("AXF_PHONE_CONNECT_ORIGIN", "https://console.test")
os.environ["AXF_PHONE_CONNECT_APPROVALS"] = "off"
os.environ["AXF_OVERLAY_MENU_SNAPSHOT"] = str(SNAPSHOT)

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import wall  # noqa: E402

_pkg = types.ModuleType("axf_console_plugins")
_pkg.__path__ = []
sys.modules.setdefault("axf_console_plugins", _pkg)
_spec = importlib.util.spec_from_file_location("axf_console_plugins.phone_connect", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
pc = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = pc
_spec.loader.exec_module(pc)
svc = sys.modules["axf_console_plugins.phone_connect.service"]
S = sys.modules["axf_console_plugins.phone_connect.store"]
E = sys.modules["axf_console_plugins.phone_connect.engine"]
OM = sys.modules["axf_console_plugins.phone_connect.overlay_menu"]

failed: list[str] = []
passed = 0


def ok(name: str, cond: object) -> None:
    global passed
    if cond:
        passed += 1
    else:
        failed.append(name)


def check(name: str, got: object, want: object) -> None:
    global passed
    if got == want:
        passed += 1
    else:
        failed.append(f"{name}: got {json.dumps(got, default=str)[:400]} want {json.dumps(want, default=str)[:400]}")


# ---- 1. the contract's fixture

if FIXTURE.exists():
    FX = json.loads(FIXTURE.read_text())
    for c in FX["settings"]:
        got = OM.norm_settings(c.get("input"))
        check(f"settings: {c['name']}", got, c["result"])
        check(f"settings flat: {c['name']}", OM.flat_settings(got), c["flat"])
    for c in FX["settingsErrors"]:
        check(f"settings errors: {c['name']}", OM.validate_settings(c["input"]), c["errors"])
    for c in FX["states"]:
        check(f"state: {c['name']}", OM.norm_state(c.get("input")), c["result"])
    for c in FX["stateErrors"]:
        check(f"state errors: {c['name']}", OM.validate_state(c["input"]), c["errors"])
else:
    print("overlay-menu: the contract fixture is not on this branch yet, its replay is left out")

REG = json.loads(SNAPSHOT.read_text())
ITEMS = list(REG["items"])
CAP = REG["capability"]

# ---- the app, a signed-in person and a session

BRETT = wall.Caller("brett", "admin", frozenset({"*"}), "session")
HOST = "console.test"
app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    request.state.axf_user = BRETT if request.headers.get("x-test-person") == "1" else wall.TOKEN_CALLER
    return await call_next(request)


app.include_router(pc.router, prefix="/api/plugins/phone-connect")
app.include_router(pc.device_router, prefix="/api/plugins/phone-connect/device")
cl = TestClient(app, base_url=f"https://{HOST}")
P = "/api/plugins/phone-connect"
M = f"{P}/overlay-menu"
PERSON = {"x-test-person": "1", "origin": f"https://{HOST}"}
SESSION = {"x-axf-session": "axf-build-test", "x-axf-via": "mcp"}
DEV = {"deviceId": "phone-0123456789abcdef", "name": "samsung SM-S948B", "app": "phone-connect-droid", "appVersion": "1.4.0",
       "platform": "android", "capabilities": ["open-url@1", "notify@1", "recorder@1", CAP]}

# ---- 2. before a phone is paired

r = cl.get(M).json()
check("no phone: four items, all off", [(i["id"], i["state"], i["shown"]) for i in r["items"]], [(i, "off", True) for i in ITEMS])
check("no phone: presence", (r["phone"]["paired"], r["phone"]["online"], r["reported"], r["stale"]), (False, False, False, True))
check("each item names its commands", r["items"][0]["commands"], {"start": "overlay.mic.mute", "stop": "overlay.mic.unmute", "toggle": "overlay.mic.toggle"})
check("a recorder has start and stop", r["items"][1]["commands"], {"start": "overlay.call-record.start", "stop": "overlay.call-record.stop"})
r = cl.post(f"{M}/command", json={"command": "overlay.mic.mute"}, headers=SESSION)
check("no phone: a command is refused unpaired", (r.status_code, r.json()["error"]["code"]), (409, "unpaired"))

r = cl.get(f"{M}/settings").json()
check("settings: the defaults", r["settings"], {"items": [{"id": i, "shown": True} for i in ITEMS], "callRecord": {"mode": "speaker-mic"},
                                                "bgVideo": {"camera": "back", "quality": "1080p"}, "bgAudio": {"micToo": True}})
ok("settings: flat keys and the catalog", r["flat"]["phoneConnect.overlayMenu.bgAudio.micToo"] is True and "phoneConnect.overlayMenu.callRecord.mode" in r["catalog"])
r = cl.put(f"{M}/settings", json={"callRecord": {"mode": "open-samsung-recorder"}, "items": [{"id": "bg-audio", "shown": True}, {"id": "bg-video", "shown": False}, {"id": "later-option", "shown": True}]}, headers=PERSON).json()
check("settings: nested change, order kept, missing items appended, an unknown id kept", (r["settings"]["callRecord"]["mode"], r["settings"]["items"]),
      ("open-samsung-recorder", [{"id": "bg-audio", "shown": True}, {"id": "bg-video", "shown": False}, {"id": "later-option", "shown": True}, {"id": "mic-mute", "shown": True}, {"id": "call-record", "shown": True}]))
r = cl.put(f"{M}/settings", json={"phoneConnect.overlayMenu.bgVideo.quality": "4k", "settings": None, "bgAudio": {"micToo": False}}, headers=SESSION).json()
check("settings: flat key change, the rest stay", (r["settings"]["bgVideo"], r["settings"]["bgAudio"], r["settings"]["callRecord"]["mode"], r["settings"]["items"][0]["id"]),
      ({"camera": "back", "quality": "4k"}, {"micToo": False}, "open-samsung-recorder", "bg-audio"))
r = cl.put(f"{M}/settings", json={"bgVideo": {"camera": "side"}, "bgAudio": {"micToo": "yes"}}, headers=PERSON)
check("settings: bad values are refused", (r.status_code, r.json()["error"]["code"], r.json()["error"]["detail"]["fields"]), (422, "validation", ["bgVideo.camera", "bgAudio.micToo"]))
check("settings: a refused change changes nothing", cl.get(f"{M}/settings").json()["settings"]["bgVideo"]["camera"], "back")
row = json.loads((TMP / "plugins/phone-connect/overlay-menu/settings.json").read_text())
ok("settings are one record under the plugin's data, stamped", row["$axf"] == "overlay-menu-settings@1" and row["updatedAt"] and row["bgVideo"]["quality"] == "4k")
r = cl.get(M).json()
check("the menu follows the settings' order and shown flags; an unknown id is not drawn", [(i["id"], i["shown"]) for i in r["items"]],
      [("bg-audio", True), ("bg-video", False), ("mic-mute", True), ("call-record", True)])
cl.put(f"{M}/settings", json={"items": [{"id": i, "shown": True} for i in ITEMS], "callRecord": {"mode": "speaker-mic"}, "bgVideo": {"quality": "1080p"}, "bgAudio": {"micToo": True}}, headers=PERSON)

r = cl.get(f"{M}/capabilities").json()
ok("capabilities: the plain call-record statement", "your own voice" in r["callRecord"]["statement"] and "only while the call is on speakerphone" in r["callRecord"]["statement"])
check("capabilities: the mode in force and the contract's words", (r["callRecord"]["mode"], r["callRecord"]["records"], r["callRecord"]["never"]),
      ("speaker-mic", REG["callRecord"]["modes"]["speaker-mic"]["records"], REG["callRecord"]["never"]))
check("capabilities: recorder starts are confirm, the rest allow", {n: c["policy"] for n, c in r["commands"].items()}, {n: c["policy"] for n, c in REG["commands"].items()})
ok("capabilities: background audio is the existing recorder", r["bgAudio"]["engine"] == "recorder@1" and r["bgAudio"]["micToo"] is True)

# ---- pair a phone that has the menu

code = cl.post(f"{P}/pair/start", headers=SESSION).json()["pairing"]["code"]
r = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON).json()
ok("a phone reporting overlay-menu@1 pairs", r.get("ok") and CAP in r["device"]["capabilities"])
TOKEN = r["token"]
PHONE = {"authorization": f"Bearer {TOKEN}", "x-axpp": "axpp@1"}
r = cl.post(f"{P}/device/hello", json={"device": {"capabilities": DEV["capabilities"], "appVersion": "1.4.0"}}, headers=PHONE).json()
ok("hello keeps the capability", r.get("ok") and CAP in S.device(DEV["deviceId"])["capabilities"])
r = cl.get(M).json()
check("paired and online, nothing reported yet", (r["phone"]["paired"], r["phone"]["online"], r["phone"]["capable"], r["reported"], r["stale"]), (True, True, True, False, False))

# ---- 3. the phone reports its state


def report(at: str, **items: dict) -> dict:
    return {"$axf": "overlay-menu@1", "at": at, "open": False,
            "items": [{"id": i, "state": "off", "since": "", "file": "", "reason": "", **items.get(i.replace("-", "_"), {})} for i in ITEMS]}


AT1 = svc.now()
st = report(AT1, call_record={"state": "on", "since": AT1, "file": "recordings/call-150000.m4a", "reason": "speaker-off"}, bg_video={"state": "unavailable", "reason": "no-permission"})
r = cl.post(f"{M}/state", json=st, headers=SESSION)
check("the console token cannot report a state", (r.status_code, r.json()["error"]["code"]), (400, "invalid"))
r = cl.post(f"{M}/state", json=st, headers={"authorization": "Bearer tok_" + "x" * 32, "x-axpp": "axpp@1"})
ok("a wrong device token cannot report a state", r.status_code in (401, 403, 404, 409, 410) and r.json()["ok"] is False)
r = cl.post(f"{M}/state", json=st, headers=PHONE).json()
ok("the paired phone reports; the answer carries the settings", r["ok"] and r["state"]["items"][1]["state"] == "on" and r["settings"]["callRecord"]["mode"] == "speaker-mic")
r = cl.get(M).json()
by = {i["id"]: i for i in r["items"]}
check("live state: call record on with its file and caution", (by["call-record"]["state"], by["call-record"]["file"], by["call-record"]["reason"], by["call-record"]["caution"], by["call-record"]["label"]),
      ("on", "recordings/call-150000.m4a", "speaker-off", True, "Recording call"))
check("live state: background video unavailable, with the reason in words", (by["bg-video"]["state"], by["bg-video"]["enabled"], by["bg-video"]["reasonLabel"]),
      ("unavailable", False, REG["reasons"]["no-permission"]["label"]))
check("live state: where it came from", (r["reported"], r["source"], r["stateAt"]), (True, "report", AT1))
row = json.loads((TMP / f"plugins/phone-connect/overlay-menu/state/{DEV['deviceId']}.json").read_text())
ok("the state is one record per phone", row["deviceId"] == DEV["deviceId"] and row["at"] == AT1 and row["receivedAt"] and len(row["items"]) == 4)
bad = report(AT1, mic_mute={"state": "on", "file": "x.m4a"}, call_record={"state": "on"}, bg_audio={"state": "on"})
r = cl.post(f"{P}/device/overlay-menu/state", json=bad, headers=PHONE)
ok("a bad report is refused with what is wrong", r.status_code == 422 and "items[0].file" in r.json()["error"]["detail"]["fields"] and "cannot both be on" in r.json()["error"]["message"])
AT2 = svc.now()
r = cl.post(f"{P}/device/overlay-menu/state", json={"state": report(AT2, mic_mute={"state": "on", "since": AT2})}, headers=PHONE).json()
ok("the device address takes the same report ({state} wrapper too)", r["ok"] and r["state"]["items"][0]["state"] == "on")
r = cl.post(f"{P}/device/overlay-menu/state", json=report(AT2), headers=SESSION)
ok("the device address refuses a caller without a device token", r.status_code >= 400)
r = cl.get(f"{P}/device/overlay-menu/settings", headers=PHONE).json()
ok("the phone reads the settings its menu draws from", r["ok"] and r["settings"]["bgAudio"]["micToo"] is True and r["flat"]["phoneConnect.overlayMenu.callRecord.mode"] == "speaker-mic")
check("GET names one phone by id; an unknown one is not found", (cl.get(f"{M}?deviceId={DEV['deviceId']}").json()["phone"]["deviceId"], cl.get(f"{M}?deviceId=phone-ffffffffffffffff").status_code), (DEV["deviceId"], 404))

# ---- 4. commands

r = cl.post(f"{M}/command", json={"command": "overlay.mic.toggle"}, headers=SESSION).json()
ok("a session may toggle the mic: queued on the phone-connect queue", r["ok"] and r["command"]["status"] == "queued" and (r["item"], r["verb"], r["policy"]) == ("mic-mute", "toggle", "allow"))
cid = r["id"]
call = cl.get(f"{P}/device/next", headers=PHONE).json()
check("the phone collects it on its long poll", (call["kind"], call["id"], call["payload"]), ("call", cid, {"tool": "overlay.mic.toggle", "arguments": {}}))
AT3 = svc.now()
r = cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid, "payload": {"did": "stop"},
                                         "state": {CAP: report(AT3)}}, headers=PHONE).json()
check("the phone's answer finishes the command", r.get("status"), "done")
r = cl.get(M).json()
check("the answer's state is the live state now (newer than the report)", (r["source"], r["stateAt"], r["items"][0]["state"]), ("capabilityState", AT3, "off"))
check("the command shows in the phone's command list", cl.get(f"{P}/commands/{cid}").json()["command"]["status"], "done")

for name in REG["commands"]:
    ok(f"{name} is a phone-connect command", E.COMMANDS[name]["capability"] == CAP and E.COMMANDS[name]["policy"] == REG["commands"][name]["policy"])
r = cl.post(f"{M}/command", json={"command": "overlay.selfie.start"}, headers=SESSION)
check("an unknown command", (r.status_code, r.json()["error"]["code"]), (404, "not_found"))
r = cl.post(f"{M}/command", json={"command": "recorder.stop"}, headers=SESSION)
check("only overlay.* commands go through here", (r.status_code, r.json()["error"]["code"]), (404, "not_found"))
r = cl.post(f"{M}/command", json={"command": "overlay.bg-video.start", "arguments": {"camera": "side"}}, headers=PERSON)
check("a bad argument", (r.status_code, r.json()["error"]["code"], r.json()["error"]["detail"]["fields"]), (422, "validation", ["arguments.camera"]))
r = cl.post(f"{M}/command", json={"command": "overlay.bg-audio.start", "arguments": {"micToo": False}}, headers=PERSON)
ok("the mic track is never an argument", r.status_code == 422 and "never by a command" in r.json()["error"]["message"])

r = cl.post(f"{M}/command", json={"command": "overlay.call-record.start"}, headers=SESSION)
ok("a session cannot start a recorder without Brett's confirm", r.status_code == 428 and r.json()["error"]["code"] == "confirmation_required" and "Brett's confirm" in r.json()["error"]["message"])
r = cl.post(f"{M}/command", json={"command": "overlay.call-record.start", "approvalId": "5c2a9d1e-3b4f-4a6c-8d7e-9f0a1b2c3d4e"}, headers=SESSION).json()
ok("a session with an approvalId starts it", r["ok"] and r["command"]["approvalId"] == "5c2a9d1e-3b4f-4a6c-8d7e-9f0a1b2c3d4e" and "confirmedBy" not in r)
check("call record start goes out with no arguments (the phone reads the setting)", cl.get(f"{P}/device/next", headers=PHONE).json()["payload"], {"tool": "overlay.call-record.start", "arguments": {}})
r = cl.post(f"{M}/command", json={"command": "overlay.bg-video.start", "arguments": {"camera": "front", "quality": "720p"}}, headers=PERSON).json()
ok("Brett's own press on the console is the confirm", r["ok"] and r["confirmedBy"] == "person" and E.is_uuid(r["command"]["approvalId"]) and r["command"]["from"]["kind"] == "person")
check("the overrides ride along", cl.get(f"{P}/device/next", headers=PHONE).json()["payload"], {"tool": "overlay.bg-video.start", "arguments": {"camera": "front", "quality": "720p"}})
r = cl.post(f"{M}/command", json={"command": "overlay.bg-video.stop"}, headers=SESSION).json()
ok("a stop never asks", r["ok"] and r["policy"] == "allow")
r = cl.post(f"{M}/command", json={"command": "overlay.menu.open", "wait": 0.3}, headers=SESSION).json()
ok("wait holds for the answer and returns the command as it stands", r["ok"] and r["command"]["status"] in ("queued", "sent") and r["item"] == "")

d = S.device(DEV["deviceId"])
S.save_device({**d, "capabilities": [c for c in d["capabilities"] if c != CAP]})
r = cl.post(f"{M}/command", json={"command": "overlay.mic.mute"}, headers=SESSION)
ok("a phone build without the menu", r.status_code == 404 and "install the current app" in r.json()["error"]["message"])
check("…shows as not capable", cl.get(M).json()["phone"]["capable"], False)
S.save_device({**S.device(DEV["deviceId"]), "capabilities": d["capabilities"], "lastSeenAt": "2026-12-01T10:00:00.000Z"})
r = cl.post(f"{M}/command", json={"command": "overlay.mic.mute"}, headers=SESSION)
ok("an offline phone: a clear error, nothing queued", r.status_code == 409 and r.json()["error"]["code"] == "offline" and r.json()["error"]["message"].startswith("Phone offline: ")
   and "was not sent" in r.json()["error"]["message"])
r = cl.get(M).json()
check("offline: the last states, marked stale", (r["phone"]["online"], r["stale"], r["reported"]), (False, True, True))

# ---- 5. plugin commands read the routes statically

js = ("import { scanPythonRoutes } from './framework/core/engines/plugin-commands.mjs'; import { readFileSync } from 'node:fs';"
      f"const r = scanPythonRoutes(readFileSync({json.dumps(str(HERE / 'overlay_menu.py'))}, 'utf8'), 'server/overlay_menu.py');"
      "console.log(JSON.stringify({ routes: r.routes.map((x) => [x.method, x.path, !!x.doc, x.body]), unread: r.unread.length }));")
try:
    out = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    check("the six routes are read statically, each with a description", out, {"unread": 0, "routes": [
        ["GET", "/overlay-menu", True, False], ["GET", "/overlay-menu/settings", True, False], ["PUT", "/overlay-menu/settings", True, True],
        ["POST", "/overlay-menu/state", True, True], ["POST", "/overlay-menu/command", True, True], ["GET", "/overlay-menu/capabilities", True, False]]})
except FileNotFoundError:
    print("overlay-menu: node is not here, the static route read is left out")

if failed:
    print(f"overlay-menu: {len(failed)} FAILED, {passed} passed")
    for f in failed:
        print("  ✗", f)
    sys.exit(1)
print(f"overlay-menu: {passed} checks passed")
