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
5. Notifications: the row sits at the top of the menu with its badge count; the list is newest first with Eastern
   times, one line collapsed and the full text expanded, and each one's own buttons (Approve / Deny, a veto's countdown
   with Deny, an alert's and a question's buttons); seen, dismiss and clear all bring the count down; one still waiting
   for an answer cannot be dismissed or cleared away; a tap in the phone's menu answers a question or an alert, never
   an approval or veto; no session answers anything.
6. The overlay's own settings (overlay-look@1, what holding the overlay opens): every setting has a default and a
   catalog row in one of the five groups; each one changes by a nested object, `group.name` or its flat full key, is
   saved in the settings row and reaches the phone with its settings; bad values and unknown keys are refused; a menu
   settings save keeps the look; presets load (a whole look, or only the colours), save under a name, are replaced by
   the same name and deleted (never a built-in one); Reset to default does one group or everything.
7. The routes are read statically by plugin commands, each with a description.
8. Reaching the phone: every answer that carries settings has `flat`, every menu and look setting and the bubble switch
   as the app's own `phoneConnect.*` keys; a save pushes one `overlay.settings.sync` (never two waiting), the phone
   collects it on its long poll; Show / Hide bubble is saved and sends overlay.bubble.show / .hide; the phone's report
   of what it cannot draw natively yet shows on the look.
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
check("no phone: the Notifications row is at the top, nothing in it", r["notifications"], {"id": "notifications", "label": "Notifications", "icon": "bell", "position": "top", "count": 0, "unseen": 0, "waiting": 0})
check("no phone: presence", (r["phone"]["paired"], r["phone"]["online"], r["reported"], r["stale"]), (False, False, False, True))
check("each item names its commands", r["items"][0]["commands"], {"start": "overlay.mic.mute", "stop": "overlay.mic.unmute", "toggle": "overlay.mic.toggle"})
check("a recorder has start and stop", r["items"][1]["commands"], {"start": "overlay.call-record.start", "stop": "overlay.call-record.stop"})
r = cl.post(f"{M}/command", json={"command": "overlay.mic.mute"}, headers=SESSION)
check("no phone: a command is refused unpaired", (r.status_code, r.json()["error"]["code"]), (409, "unpaired"))

r = cl.get(f"{M}/settings").json()
check("settings: the defaults, built from the whole catalog", r["settings"], OM.norm_settings({}))
ok("settings: call record defaults to both-sides (our own capture)", r["settings"]["callRecord"]["mode"] == "both-sides")
ok("settings: the new per-recorder settings are there with their defaults",
   (r["settings"]["bgVideo"]["fps"], r["settings"]["bgVideo"]["recordMic"], r["settings"]["bgVideo"]["maxLength"],
    r["settings"]["bgAudio"]["format"], r["settings"]["bgAudio"]["quality"]) == ("30", True, "off", "m4a", "high"))
ok("settings: flat keys and the catalog carry every setting",
   r["flat"]["phoneConnect.overlayMenu.bgAudio.micToo"] is True
   and all(k in r["catalog"] for k in ("phoneConnect.overlayMenu.callRecord.mode", "phoneConnect.overlayMenu.bgVideo.fps", "phoneConnect.overlayMenu.bgAudio.format")))
r = cl.put(f"{M}/settings", json={"callRecord": {"mode": "speaker-mic"}, "bgVideo": {"fps": "60", "orientation": "landscape"}, "items": [{"id": "bg-audio", "shown": True}, {"id": "bg-video", "shown": False}, {"id": "later-option", "shown": True}]}, headers=PERSON).json()
check("settings: nested change, order kept, missing items appended, an unknown id kept", (r["settings"]["callRecord"]["mode"], r["settings"]["bgVideo"]["fps"], r["settings"]["bgVideo"]["orientation"], r["settings"]["items"]),
      ("speaker-mic", "60", "landscape", [{"id": "bg-audio", "shown": True}, {"id": "bg-video", "shown": False}, {"id": "later-option", "shown": True}, {"id": "mic-mute", "shown": True}, {"id": "call-record", "shown": True}]))
r = cl.put(f"{M}/settings", json={"phoneConnect.overlayMenu.bgVideo.quality": "4k", "phoneConnect.overlayMenu.bgAudio.format": "wav", "settings": None, "bgAudio": {"micToo": False}}, headers=SESSION).json()
check("settings: flat key change, the rest stay", (r["settings"]["bgVideo"]["quality"], r["settings"]["bgVideo"]["fps"], r["settings"]["bgAudio"]["micToo"], r["settings"]["bgAudio"]["format"], r["settings"]["callRecord"]["mode"], r["settings"]["items"][0]["id"]),
      ("4k", "60", False, "wav", "speaker-mic", "bg-audio"))
r = cl.put(f"{M}/settings", json={"bgVideo": {"camera": "side"}, "bgAudio": {"micToo": "yes"}}, headers=PERSON)
check("settings: bad values are refused", (r.status_code, r.json()["error"]["code"], r.json()["error"]["detail"]["fields"]), (422, "validation", ["bgVideo.camera", "bgAudio.micToo"]))
check("settings: a refused change changes nothing", cl.get(f"{M}/settings").json()["settings"]["bgVideo"]["camera"], "back")
row = json.loads((TMP / "plugins/phone-connect/overlay-menu/settings.json").read_text())
ok("settings are one record under the plugin's data, stamped", row["$axf"] == "overlay-menu-settings@1" and row["updatedAt"] and row["bgVideo"]["quality"] == "4k")
r = cl.get(M).json()
check("the menu follows the settings' order and shown flags; an unknown id is not drawn", [(i["id"], i["shown"]) for i in r["items"]],
      [("bg-audio", True), ("bg-video", False), ("mic-mute", True), ("call-record", True)])
cl.put(f"{M}/settings", json=OM.norm_settings({}), headers=PERSON)  # back to the defaults for the rest of the run

r = cl.get(f"{M}/capabilities").json()
ok("capabilities: the plain call-record statement names our own capture, no outside app", "our own" in r["callRecord"]["statement"].lower() and "media drop" in r["callRecord"]["statement"].lower() and "cube" in r["callRecord"]["statement"].lower())
check("capabilities: the mode in force and the contract's words", (r["callRecord"]["mode"], r["callRecord"]["records"], r["callRecord"]["never"]),
      ("both-sides", REG["callRecord"]["modes"]["both-sides"]["records"], REG["callRecord"]["never"]))
check("capabilities: recorder starts are confirm, the rest allow", {n: c["policy"] for n, c in r["commands"].items()}, {n: c["policy"] for n, c in REG["commands"].items()})
ok("capabilities: background audio is the existing recorder", r["bgAudio"]["engine"] == "recorder@1" and r["bgAudio"]["micToo"] is True)
ok("capabilities: background video lists its settings", set(REG["items"]["bg-video"]["settings"]) >= {"bgVideo.fps", "bgVideo.bitrate", "bgVideo.orientation", "bgVideo.recordMic", "bgVideo.saveLocation", "bgVideo.maxLength"})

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
ok("the paired phone reports; the answer carries the settings", r["ok"] and r["state"]["items"][1]["state"] == "on" and r["settings"]["callRecord"]["mode"] == "both-sides")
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
ok("the phone reads the settings its menu draws from", r["ok"] and r["settings"]["bgAudio"]["micToo"] is True and r["flat"]["phoneConnect.overlayMenu.callRecord.mode"] == "both-sides")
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

# ---- 5. notifications: the row at the top of the menu

PO = sys.modules["axf_console_plugins.phone_connect.popups"]
AP = sys.modules["axf_console_plugins.phone_connect.approvals"]
N = f"{M}/notifications"
check("Eastern time, winter and summer", (OM.eastern("2026-12-19T20:42:00.000Z"), OM.eastern("2026-07-04T16:05:00.000Z"), OM.eastern("nope")), ("Dec 19, 3:42 PM ET", "Jul 4, 12:05 PM ET", ""))
T0 = E.ms(svc.now())
ap = PO.raise_popup(PO.from_feed({"id": "0b6f6c1e-58a1-4a53-9f0c-2f1d3c4b5a69", "kind": "approval", "actions": ["approve", "decline"], "tool": "github.merge",
                                  "title": "Merge PR 1224", "summary": "Merges the pull request into main.\nIt was reviewed."}, E.iso(T0 - 4000)), AP.BY, DEV["deviceId"], at=E.iso(T0 - 4000))
ve = PO.raise_popup(PO.from_feed({"id": "1c7a7d2f-69b2-4b64-8a1d-3a2e4d5c6b7a", "kind": "veto", "actions": ["deny", "approve-now", "shelve"], "tool": "vps.run",
                                  "title": "Restart the console", "summary": "docker restart axf-console", "secondsLeft": 90}, E.iso(T0 - 3000)), AP.BY, DEV["deviceId"], at=E.iso(T0 - 3000))
r = cl.post(f"{P}/popups", json={"title": "Step over its time cap", "message": "s3 ran 40 min of 30.", "details": "Build overlay-notifications, step s3.\nStarted 2:10 PM.",
                                 "buttons": [{"id": "kill", "label": "Kill it", "style": "danger"}, {"id": "keep-going", "label": "Keep going", "style": "primary"}], "default": "keep-going"}, headers=SESSION).json()
ok("a question is raised", r.get("ok") and r["popup"]["state"] == "open")
cu = r["popup"]
import time as _time  # noqa: E402
_time.sleep(0.01)
r = cl.post(f"{P}/notify", json={"kind": "fyi", "title": "Build finished", "body": "overlay-notifications landed on main.", "url": "https://console.test/?axf-open=view:builds"}, headers=SESSION).json()
ok("a notification is sent", r.get("ok"))
r = cl.get(N).json()
al = next((n for n in r["items"] if n["kind"] == "alert"), None)
ok("every notification the phone was sent is on the list", al is not None and al["title"] == "Build finished")
check("the list: newest first, with the row's place and its counts", ([n["id"] for n in r["items"]], r["position"], r["label"], r["count"], r["unseen"], r["waiting"], r["timeZone"]),
      ([al["id"], cu["id"], ve["id"], ap["id"]], "top", "Notifications", 4, 4, 3, "America/New_York"))
by = {n["id"]: n for n in r["items"]}
ok("each one carries its time in Eastern", all(n["time"] == OM.eastern(n["at"]) and n["time"].endswith(" ET") for n in r["items"]))
check("an approval: Approve and Deny right there, decided through the hub", ([(b["id"], b["label"]) for b in by[ap["id"]]["buttons"]], by[ap["id"]]["decides"], by[ap["id"]]["approval"]["approvalId"], by[ap["id"]]["waiting"]),
      ([("approve", "Approve"), ("deny", "Deny")], "hub", "0b6f6c1e-58a1-4a53-9f0c-2f1d3c4b5a69", True))
ok("a veto: its countdown with Deny (and Approve, Shelve when the hub offers them)", [b["id"] for b in by[ve["id"]]["buttons"]] == ["deny", "approve", "shelve"]
   and 0 < by[ve["id"]]["secondsLeft"] <= 90 and by[ve["id"]]["decides"] == "hub")
check("a question: its own buttons", ([b["id"] for b in by[cu["id"]]["buttons"]], by[cu["id"]]["decides"]), (["kill", "keep-going"], "tap"))
check("an alert: Open for its link, then OK", [(b["id"], b.get("target", "")) for b in al["buttons"]], [("open", "https://console.test/?axf-open=view:builds"), ("ok", "")])
check("collapsed it is one line; expanded, its full text and details", (by[ap["id"]]["line"], by[ap["id"]]["text"], by[cu["id"]]["details"]),
      ("Merge PR 1224", "Merges the pull request into main.\nIt was reviewed.", "Build overlay-notifications, step s3.\nStarted 2:10 PM."))
check("the menu's row carries the badge", cl.get(M).json()["notifications"], {"id": "notifications", "label": "Notifications", "icon": "bell", "position": "top", "count": 4, "unseen": 4, "waiting": 3})
check("the list can be cut short; the counts stay whole", (lambda x: (len(x["items"]), x["count"]))(cl.get(f"{N}?limit=2").json()), (2, 4))

r = cl.post(f"{N}/seen", json={"ids": [al["id"]]}, headers=SESSION).json()
check("seen: one, and the count goes down", (r["marked"], r["unseen"], next(n["seen"] for n in r["items"] if n["id"] == al["id"])), (1, 3, True))
r = cl.post(f"{N}/seen", json={"ids": "all"}, headers=SESSION)
check("seen: ids is a list", (r.status_code, r.json()["error"]["code"]), (422, "validation"))
r = cl.post(f"{N}/seen", json={}, headers=PERSON).json()
check("seen: all of them", (r["marked"], r["unseen"], r["count"]), (3, 0, 4))
check("seen twice changes nothing", cl.post(f"{N}/seen", json={}, headers=PERSON).json()["marked"], 0)

r = cl.post(f"{N}/{ap['id']}/dismiss", headers=PERSON)
ok("one still waiting for an answer cannot be dismissed", r.status_code == 403 and "answer it first" in r.json()["error"]["message"])
check("an unknown one", cl.post(f"{N}/nope/dismiss", headers=PERSON).status_code, 404)
r = cl.post(f"{P}/popups/{cu['id']}/answer", json={"button": "kill"}, headers=SESSION)
check("a session cannot press a notification's button", (r.status_code, r.json()["error"]["code"]), (403, "denied"))

DN = f"{P}/device/overlay-menu/notifications"
TAP = {"kind": "person", "tap": "7d3e2f1a-4b5c-4d6e-8f70-1a2b3c4d5e6f"}
r = cl.get(DN, headers=PHONE).json()
check("the phone reads the same list for its menu", (r["ok"], r["count"], r["position"]), (True, 4, "top"))
ok("…only with its device token", cl.get(DN, headers=SESSION).status_code >= 400)
r = cl.post(f"{DN}/{cu['id']}/act", json={"button": "kill"}, headers=PHONE)
check("the phone: a press without Brett's tap is refused", (r.status_code, r.json()["error"]["code"]), (403, "denied"))
r = cl.post(f"{DN}/{ap['id']}/act", json={"button": "approve", "by": TAP}, headers=PHONE)
ok("the phone: an approval is never decided here", r.status_code == 403 and "approval prompt" in r.json()["error"]["message"] and S.popup(ap["id"])["state"] == "open")
r = cl.post(f"{DN}/{cu['id']}/act", json={"button": "later", "by": TAP}, headers=PHONE)
check("the phone: only one of its buttons", (r.status_code, r.json()["error"]["code"]), (422, "validation"))
r = cl.post(f"{DN}/{cu['id']}/act", json={"button": "kill", "by": TAP}, headers=PHONE).json()
rec = S.popup(cu["id"])
ok("the phone: Brett's tap on a question's button is the answer", r["ok"] and r["notification"]["state"] == "answered" and r["notification"]["buttons"] == []
   and r["notification"]["outcome"] == "Kill it." and r["waiting"] == 2 and (rec["answer"]["button"], rec["answer"]["how"], rec["answer"]["by"]["via"]) == ("kill", "tap", "phone"))
r = cl.post(f"{DN}/{cu['id']}/act", json={"button": "kill", "by": TAP}, headers=PHONE)
check("…once", (r.status_code, r.json()["error"]["code"]), (410, "expired"))
r = cl.post(f"{DN}/{al['id']}/act", json={"button": "open", "by": TAP}, headers=PHONE).json()
check("the phone: an alert's Open answers it and names where to go", (r["notification"]["state"], r["target"]), ("answered", "https://console.test/?axf-open=view:builds"))

r = cl.post(f"{N}/{cu['id']}/dismiss", headers=SESSION).json()
check("dismiss: an answered one leaves the list", (r["dismissed"], r["count"], [n["id"] for n in r["items"]]), (cu["id"], 3, [al["id"], ve["id"], ap["id"]]))
r = cl.post(f"{DN}/clear", headers=PHONE).json()
check("clear all: the ones still waiting for an answer stay", (r["cleared"], r["kept"], sorted(n["id"] for n in r["items"])), (1, 2, sorted([ve["id"], ap["id"]])))
PO.gone(ap["id"])
r = cl.post(f"{N}/clear", headers=PERSON).json()
check("clear all: one decided somewhere else goes too", (r["cleared"], r["count"], r["items"][0]["id"]), (1, 1, ve["id"]))
ok("nothing was deleted: a cleared pop-up keeps its record", S.popup(al["id"])["dismissedAt"] and S.popup(al["id"])["state"] == "answered")
r = cl.post(f"{P}/device/overlay-menu/state", json=report(svc.now()), headers=PHONE).json()
check("the phone's state report is answered with the row's badge", (r["notifications"]["count"], r["notifications"]["unseen"], r["notifications"]["position"]), (1, 0, "top"))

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

# ---- 6. the overlay's own settings: look, colors, position, animations, behavior; presets; reset

L = f"{M}/look"
PRE = "phoneConnect.overlay"
r = cl.get(L).json()
check("look: the five groups, in order", [g["id"] for g in r["groups"]], ["look", "colors", "position", "animations", "behavior"])
ok("look: tons of settings, each with a label, a level, a default that fits and its group",
   len(r["catalog"]) >= 45 and all(d["label"] and d["level"] in ("simple", "basic", "developer", "administrator") and d["group"] in [g["id"] for g in r["groups"]]
                                   and k == f"{PRE}.{d['path']}" and not OM._look_value_error(d, d["default"]) for k, d in r["catalog"].items()))
ok("look: every group has settings", all(any(d["group"] == g["id"] for d in r["catalog"].values()) for g in r["groups"]))
check("look: the defaults before anything is saved", (r["settings"]["look"]["shape"], r["settings"]["colors"]["background"], r["settings"]["behavior"]["longPressAction"],
      r["flat"][f"{PRE}.look.opacity"], r["changed"], r["preset"]), ("bubble", "accent", "settings", 90, [], ""))
for name in ("shape", "size", "icon", "opacity", "rounding", "background", "blur", "border", "shadow", "mode", "skin"):
    ok(f"look.{name} is a setting", f"{PRE}.look.{name}" in r["catalog"])
for rel in ("position.anchor", "position.snap", "position.perOrientation", "position.drag", "position.menuSide", "animations.enabled", "animations.open", "animations.close",
            "animations.speed", "animations.bounce", "animations.badgePulse", "behavior.startAs", "behavior.autoHide", "behavior.idleAfter", "behavior.tapAction",
            "behavior.longPressAction", "behavior.haptics", "behavior.recordingDot", "colors.background", "colors.menuText", "colors.badge", "colors.button", "colors.accent"):
    ok(f"{rel} is a setting", f"{PRE}.{rel}" in r["catalog"])


def fits(d: dict) -> object:
    """A value other than the default that fits the setting."""
    if d["type"] == "boolean":
        return not d["default"]
    if d["type"] == "enum":
        return next(v for v in d["values"] if v != d["default"])
    if d["type"] == "number":
        return d["min"] if d["default"] != d["min"] else d["max"]
    if d["type"] == "color":
        return "#12ab9F" if d["default"] != "info" else "muted"
    return "midnight-glass"


moved = 0
for key, d in r["catalog"].items():
    v = fits(d)
    a = cl.put(L, json={key: v}, headers=SESSION).json()
    moved += a.get("ok") is True and a["flat"][key] == v and OM._dig(a["settings"], d["path"]) == v and a["changed"] == [d["path"]]
    cl.put(L, json={d["path"]: d["default"]}, headers=SESSION)
check("look: every single setting changes by its command and is read back", moved, len(r["catalog"]))
r = cl.put(L, json={"look": {"shape": "pill", "opacity": 75}, "colors.background": "surface", f"{PRE}.animations.speed": "fast"}, headers=PERSON).json()
check("look: nested, group.name and flat full keys in one change; the rest stay", (r["settings"]["look"]["shape"], r["settings"]["look"]["opacity"], r["settings"]["colors"]["background"],
      r["settings"]["animations"]["speed"], r["settings"]["look"]["size"], r["changed"]), ("pill", 75, "surface", "fast", "medium", ["animations.speed", "colors.background", "look.opacity", "look.shape"]))
row = json.loads((TMP / "plugins/phone-connect/overlay-menu/settings.json").read_text())
ok("look: saved in the settings row, next to the menu's settings", row["overlay"]["look"]["shape"] == "pill" and row["$axf"] == "overlay-menu-settings@1" and isinstance(row["items"], list))
for bad, fields in (({"look.shape": "triangle"}, ["look.shape"]), ({"look.opacity": 5}, ["look.opacity"]), ({"look.opacity": 72}, ["look.opacity"]), ({"look.opacity": True}, ["look.opacity"]),
                    ({"colors.badge": "pink"}, ["colors.badge"]), ({"colors.badge": "#12"}, ["colors.badge"]), ({"animations": {"enabled": "yes"}}, ["animations.enabled"]),
                    ({"look.sparkle": True}, ["look.sparkle"]), ({"behavior": {"selfDestruct": True}}, ["behavior.selfDestruct"]), ({"look.skin": "No Spaces!"}, ["look.skin"]), ({}, [""])):
    a = cl.put(L, json=bad, headers=SESSION)
    check(f"look: {json.dumps(bad)} is refused", (a.status_code, a.json()["error"]["code"], a.json()["error"]["detail"]["fields"]), (422, "validation", fields))
check("look: a refused change changes nothing", cl.get(L).json()["settings"]["look"]["shape"], "pill")
cl.put(f"{M}/settings", json={"bgVideo": {"fps": "24"}}, headers=PERSON)
check("look: a menu settings save keeps it", (cl.get(L).json()["settings"]["look"]["shape"], cl.get(f"{M}/settings").json()["settings"]["bgVideo"]["fps"]), ("pill", "24"))
cl.put(f"{M}/settings", json={"bgVideo": {"fps": "30"}}, headers=PERSON)
r = cl.get(f"{P}/device/overlay-menu/settings", headers=PHONE).json()
check("look: the phone reads it with its settings", (r["overlay"]["look"]["shape"], r["overlay"]["colors"]["background"], r["overlay"]["behavior"]["longPressAction"], r["overlay"]["behavior"]["longPressMs"]),
      ("pill", "surface", "settings", 500))
ok("look: the phone's address needs the device token", cl.get(f"{P}/device/overlay-menu/settings").status_code >= 400)

r = cl.get(f"{L}/presets").json()
check("presets: the built-in looks and colour sets", [(p["id"], p["scope"], p["builtin"]) for p in r["presets"]],
      [("default", "all", True), ("glass-pill", "all", True), ("edge-bar", "all", True), ("quiet", "all", True), ("loud", "all", True),
       ("colors-theme", "colors", True), ("colors-mono", "colors", True), ("colors-contrast", "colors", True), ("colors-signal", "colors", True)])
ok("presets: every built-in value fits its setting", all(not OM._look_value_error(OM.LOOK[k], v) for p in OM.BUILTIN_PRESETS for k, v in p["values"].items()))
r = cl.post(f"{L}/presets", json={"name": "  My  Pill "}, headers=PERSON).json()
check("presets: save the look as it is under a name", (r["saved"], r["preset"], [(p["id"], p["label"], p["values"]["look.shape"]) for p in r["presets"] if not p["builtin"]]),
      ("my-pill", "my-pill", [("my-pill", "My Pill", "pill")]))
r = cl.put(L, json={"look.shape": "bar"}, headers=PERSON).json()
check("presets: a change by hand drops the loaded mark", r["preset"], "")
r = cl.post(f"{L}/presets/colors-mono/apply", headers=SESSION).json()
check("presets: a colour set changes only the colours", (r["applied"], r["preset"], r["settings"]["colors"]["background"], r["settings"]["colors"]["button"], r["settings"]["look"]["shape"], r["settings"]["look"]["opacity"]),
      ("colors-mono", "colors-mono", "surface", "text", "bar", 75))
r = cl.post(f"{L}/presets/loud/apply", headers=SESSION).json()
check("presets: a whole look replaces every setting", (r["settings"]["look"]["size"], r["settings"]["colors"]["background"], r["settings"]["look"]["shape"], r["settings"]["animations"]["speed"], r["settings"]["colors"]["button"]),
      ("huge", "danger", "bubble", "normal", "accent"))
r = cl.post(f"{L}/presets/my-pill/apply", headers=PERSON).json()
check("presets: a saved one loads back exactly what was saved", (r["preset"], r["settings"]["look"]["shape"], r["settings"]["look"]["opacity"], r["settings"]["colors"]["background"], r["settings"]["animations"]["speed"]),
      ("my-pill", "pill", 75, "surface", "fast"))
cl.put(L, json={"look.shape": "bar"}, headers=PERSON)
r = cl.post(f"{L}/presets", json={"name": "my pill"}, headers=PERSON).json()
check("presets: the same name again replaces it", [(p["id"], p["values"]["look.shape"]) for p in r["presets"] if not p["builtin"]], [("my-pill", "bar")])
for body, code, status in (({"name": ""}, "validation", 422), ({"name": "Default"}, "validation", 422), ({}, "validation", 422)):
    a = cl.post(f"{L}/presets", json=body, headers=PERSON)
    check(f"presets: saving {json.dumps(body)} is refused", (a.status_code, a.json()["error"]["code"]), (status, code))
a = cl.post(f"{L}/presets/nope/apply", headers=SESSION)
check("presets: an unknown one is not found", (a.status_code, a.json()["error"]["code"]), (404, "not_found"))
a = cl.post(f"{L}/presets/loud/delete", headers=PERSON)
check("presets: a built-in one cannot be deleted", (a.status_code, a.json()["error"]["code"]), (403, "denied"))
r = cl.post(f"{L}/presets/my-pill/delete", headers=PERSON).json()
check("presets: a saved one is deleted, the look stays", (r["deleted"], [p["id"] for p in r["presets"] if not p["builtin"]], r["settings"]["look"]["shape"]), ("my-pill", [], "bar"))

r = cl.post(f"{L}/reset", json={"group": "colors"}, headers=SESSION).json()
check("reset: one group goes back, the others stay", (r["reset"], r["settings"]["colors"]["background"], r["settings"]["look"]["shape"], r["settings"]["animations"]["speed"]), ("colors", "accent", "bar", "fast"))
a = cl.post(f"{L}/reset", json={"group": "sounds"}, headers=SESSION)
check("reset: an unknown group is refused", (a.status_code, a.json()["error"]["code"]), (422, "validation"))
cl.post(f"{L}/presets", json={"name": "Keep me"}, headers=PERSON)
r = cl.post(f"{L}/reset", headers=PERSON).json()
check("reset to default: everything, saved presets stay", (r["reset"], r["changed"], r["preset"], r["settings"] == OM.look_nested(OM.LOOK_DEFAULTS), [p["id"] for p in r["presets"] if not p["builtin"]]),
      ("all", [], "default", True, ["keep-me"]))
r = cl.post(f"{P}/device/overlay-menu/state", json=report(svc.now()), headers=PHONE).json()
check("the phone's state report is answered with the look too", r["overlay"]["look"]["shape"], "bubble")

# ---- 8. reaching the phone

r = cl.get(f"{P}/device/overlay-menu/settings", headers=PHONE).json()
look_keys = {f"{PRE}.{rel}" for rel in OM.LOOK}
ok("flat: every look setting, every menu setting and the bubble switch as the app's keys",
   look_keys <= set(r["flat"]) and set(REG["settings"]) <= set(r["flat"]) and r["flat"]["phoneConnect.overlayMenu.bubble"] is True)
ok("flat: only the app's namespace, plain values", all(k.startswith("phoneConnect.") for k in r["flat"]) and isinstance(r["flat"]["phoneConnect.overlayMenu.items"], list))
while cl.get(f"{P}/device/next?wait=0", headers=PHONE).status_code == 200:
    pass  # the syncs the look changes above queued
r = cl.put(L, json={"look.shape": "pill"}, headers=PERSON).json()
ok("a look save pushes a sync to the phone", r["pushed"]["sent"] is True and r["pushed"].get("already") is not True)
first = r["pushed"]["id"]
r = cl.put(L, json={"colors.background": "danger"}, headers=PERSON).json()
check("a second save while one waits does not queue another", (r["pushed"]["sent"], r["pushed"]["id"], r["pushed"].get("already")), (True, first, True))
call = cl.get(f"{P}/device/next", headers=PHONE).json()
check("the phone collects the sync on its long poll", (call["id"], call["payload"]), (first, {"tool": "overlay.settings.sync", "arguments": {}}))
cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": first, "payload": {"applied": 3}}, headers=PHONE)
r = cl.get(f"{P}/device/overlay-menu/settings", headers=PHONE).json()
check("…and pulls what changed", (r["flat"][f"{PRE}.look.shape"], r["flat"][f"{PRE}.colors.background"]), ("pill", "danger"))
r = cl.put(f"{M}/settings", json={"bgVideo": {"fps": "60"}}, headers=PERSON).json()
ok("a menu settings save pushes too", r["pushed"]["sent"] is True and r["pushed"]["id"] != first)
cl.get(f"{P}/device/next", headers=PHONE)
r = cl.post(f"{L}/presets/quiet/apply", headers=PERSON).json()
ok("loading a preset pushes", r["pushed"]["sent"] is True)
cl.get(f"{P}/device/next", headers=PHONE)
r = cl.post(f"{L}/reset", headers=PERSON).json()
ok("a reset pushes", r["pushed"]["sent"] is True)
cl.get(f"{P}/device/next", headers=PHONE)

B = f"{M}/bubble"
r = cl.put(B, json={"shown": False}, headers=SESSION).json()
check("hide the bubble: saved and sent", (r["shown"], r["pushed"]["sent"], cl.get(f"{M}/settings").json()["bubble"], cl.get(M).json()["bubble"]), (False, True, False, False))
check("the phone gets overlay.bubble.hide", cl.get(f"{P}/device/next", headers=PHONE).json()["payload"]["tool"], "overlay.bubble.hide")
check("the phone's settings carry it", cl.get(f"{P}/device/overlay-menu/settings", headers=PHONE).json()["flat"]["phoneConnect.overlayMenu.bubble"], False)
r = cl.put(B, json={"shown": True}, headers=SESSION).json()
check("show it again", (r["shown"], cl.get(f"{P}/device/next", headers=PHONE).json()["payload"]["tool"]), (True, "overlay.bubble.show"))
a = cl.put(B, json={"shown": "yes"}, headers=SESSION)
check("shown must be true or false", (a.status_code, a.json()["error"]["code"]), (422, "validation"))
cl.put(L, json={"look.opacity": 70}, headers=PERSON)
check("a look save keeps the bubble switch", cl.get(f"{M}/settings").json()["bubble"], True)
cl.get(f"{P}/device/next", headers=PHONE)

r = cl.post(f"{P}/device/overlay-menu/state", json={"state": report(svc.now()), "overlay": {"notYet": ["look.blur", "look.nope", 3]}}, headers=PHONE).json()
ok("the state report is answered with the flat keys", r["ok"] and r["flat"][f"{PRE}.look.opacity"] == 70)
check("the look says which settings the phone cannot draw yet (known keys only)", cl.get(L).json()["phone"]["notYet"], ["look.blur"])

# ---- 7. plugin commands read the routes statically

js = ("import { scanPythonRoutes } from './framework/core/engines/plugin-commands.mjs'; import { readFileSync } from 'node:fs';"
      f"const r = scanPythonRoutes(readFileSync({json.dumps(str(HERE / 'overlay_menu.py'))}, 'utf8'), 'server/overlay_menu.py');"
      "console.log(JSON.stringify({ routes: r.routes.map((x) => [x.method, x.path, !!x.doc, x.body]), unread: r.unread.length }));")
try:
    out = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    check("the eighteen routes are read statically, each with a description", out, {"unread": 0, "routes": [
        ["GET", "/overlay-menu", True, False], ["GET", "/overlay-menu/settings", True, False], ["PUT", "/overlay-menu/settings", True, True],
        ["POST", "/overlay-menu/state", True, True], ["POST", "/overlay-menu/command", True, True], ["GET", "/overlay-menu/capabilities", True, False],
        ["GET", "/overlay-menu/notifications", True, False], ["POST", "/overlay-menu/notifications/seen", True, True],
        ["POST", "/overlay-menu/notifications/clear", True, False], ["POST", "/overlay-menu/notifications/{nid}/dismiss", True, False],
        ["GET", "/overlay-menu/look", True, False], ["PUT", "/overlay-menu/look", True, True], ["POST", "/overlay-menu/look/reset", True, True],
        ["GET", "/overlay-menu/look/presets", True, False], ["POST", "/overlay-menu/look/presets", True, True],
        ["POST", "/overlay-menu/look/presets/{pid}/apply", True, False], ["POST", "/overlay-menu/look/presets/{pid}/delete", True, False],
        ["PUT", "/overlay-menu/bubble", True, True]]})
except FileNotFoundError:
    print("overlay-menu: node is not here, the static route read is left out")

if failed:
    print(f"overlay-menu: {len(failed)} FAILED, {passed} passed")
    for f in failed:
        print("  ✗", f)
    sys.exit(1)
print(f"overlay-menu: {passed} checks passed")
