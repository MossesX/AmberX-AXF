"""The phone's recorders (recorders@1): the call, video and audio recorder, end to end against a throwaway console, and
the phone app's side of the same contract read from its source.

    python apps/console-web/plugins/phone-connect/test_recorders.py

Part 1, the console: GET recorders and recorders/helper name what stops a recorder (no phone, an app that does not
report overlay-menu@1, the phone offline, the call-capture helper off, a reason the recorder reported, the other
recorder holding the microphone), and a start still goes through overlay-menu@1's command route with its confirm.
The first phone in this test reports exactly what the live phone's app 0.4.0 reported on Dec 22 2026, which is the
case nobody could see: every recorder command refused before it reached the phone.

Part 2, the phone app (apps/phone-connect, compiled only in CI): its source is held to the contract snapshot
framework/schemas/overlay-menu.json, because each recorder was written on its own and they did not agree:
the capability the app reports, the state words every recorder sends, the settings keys they read, the reason words,
the helper's manifest entry, and the notification ids.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path[:0] = [str(HERE / "server"), str(ROOT / "apps/console-web/server"), str(ROOT / "framework/python")]

passed = 0
failed: list[str] = []


def check(name: str, got, want) -> None:
    global passed
    if got == want:
        passed += 1
    else:
        failed.append(f"{name}\n    got  {json.dumps(got, default=str)[:700]}\n    want {json.dumps(want, default=str)[:700]}")


def ok(name: str, cond) -> None:
    check(name, bool(cond), True)


SNAP = json.loads((ROOT / "framework/schemas/overlay-menu.json").read_text())

# ---- a throwaway console (as test_overlay_menu.py) --------------------------------------------------------------------

TMP = tempfile.mkdtemp(prefix="phone-connect-recorders-test-")
os.environ["AXF_STATE"] = str(Path(TMP) / "state.json")
os.environ["AXF_PLUGINS_DATA_DIR"] = str(Path(TMP) / "plugins")
os.environ["AXF_DATA_STORE_DIR"] = str(Path(TMP) / "data-store")
os.environ.pop("AXF_DATA_URL", None)
os.environ.setdefault("AXF_PHONE_CONNECT_ORIGIN", "https://console.amberxai.com")
os.environ["AXF_PHONE_CONNECT_APPROVALS"] = "off"

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import wall  # noqa: E402

_pkg = types.ModuleType("axf_console_plugins")
_pkg.__path__ = []
sys.modules.setdefault("axf_console_plugins", _pkg)
_spec = importlib.util.spec_from_file_location("axf_console_plugins.phone_connect", HERE / "server/__init__.py",
                                               submodule_search_locations=[str(HERE / "server")])
pc = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = pc
_spec.loader.exec_module(pc)
REC = sys.modules["axf_console_plugins.phone_connect.recorders"]
svc = sys.modules["axf_console_plugins.phone_connect.service"]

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
PERSON = {"x-test-person": "1", "origin": f"https://{HOST}"}
SESSION = {"x-axf-session": "axf-build-test", "x-axf-via": "cli"}
OLD_CAPS = ["open-url@1", "notify@1", "approvals@1", "recorder@1", "voice@1"]  # what app 0.4.0 said
DEV = {"deviceId": "phone-0123456789abcdef", "name": "samsung SM-S948U1", "app": "phone-connect-droid", "appVersion": "0.4.0",
       "platform": "android", "capabilities": OLD_CAPS}


def recs(j: dict) -> dict[str, dict]:
    return {r["id"]: r for r in j.get("recorders", [])}


def codes(r: dict) -> list[str]:
    return [b["code"] for b in r["blockers"]]


def state(at: str, **items) -> dict:
    """An overlay-menu@1 state report: every item off unless named, e.g. bg_video=("on", "Video.mp4", "")."""
    rows = []
    for iid in SNAP["items"]:
        st, file, reason = items.get(iid.replace("-", "_"), ("off", "", ""))
        rows.append({"id": iid, "state": st, "since": at if st != "off" else "", "file": file, "reason": reason})
    return {"state": {"$axf": SNAP["tag"], "at": at, "open": False, "items": rows}}


# ---- no phone ---------------------------------------------------------------------------------------------------------

r = cl.get(f"{P}/recorders")
j = r.json()
check("GET recorders answers", (r.status_code, j["$axf"]), (200, "recorders@1"))
check("three recorders: call, video, audio", list(recs(j)), ["call", "video", "audio"])
check("each one is its overlay item", [x["item"] for x in j["recorders"]], ["call-record", "bg-video", "bg-audio"])
ok("no phone: nothing is ready, and it says to pair", not j["ready"] and all(codes(x) == ["unpaired"] for x in j["recorders"]) and "pair" in j["summary"].lower())
ok("every blocker carries the fix in words", all(b["message"] and b["fix"] for x in j["recorders"] for b in x["blockers"]))
ok("each recorder names the commands that drive it", all(x["commands"].get("start", "").startswith("overlay.") and x["commands"].get("stop") for x in j["recorders"]))
ok("each recorder names the permissions it needs on the phone",
   "CAMERA" in recs(j)["video"]["needs"]["permissions"] and all("RECORD_AUDIO" in x["needs"]["permissions"] for x in j["recorders"]))

# ---- the live case: a phone on app 0.4.0, which never reported overlay-menu@1 ------------------------------------------

code = cl.post(f"{P}/pair/start", headers=SESSION).json()["pairing"]["code"]
claim = cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON).json()
if "token" not in claim:
    print("recorders: could not pair the test phone:", json.dumps(claim)[:400])
    sys.exit(1)
DEVH = {"authorization": f"Bearer {claim['token']}", "x-axpp": "axpp@1"}
cl.post(f"{P}/device/hello", json={"device": {"capabilityState": {"recorder@1": {"running": False}}}}, headers=DEVH)
for cmd in ("overlay.call-record.start", "overlay.bg-video.start", "overlay.bg-audio.start"):
    r = cl.post(f"{P}/overlay-menu/command", json={"command": cmd}, headers=PERSON)
    check(f"app 0.4.0: {cmd} is refused before it reaches the phone", (r.status_code, r.json()["error"]["code"]), (404, "not_found"))
j = cl.get(f"{P}/recorders").json()
ok("…and the view says why: the app does not report the overlay menu", not j["ready"] and all(codes(x)[0] == "app-old" for x in j["recorders"]))
b = recs(j)["video"]["blockers"][0]
ok("…naming the phone's version and the one to install", "0.4.0" in b["message"] and "overlay-menu@1" in b["message"] and svc.APP_VERSION in b["fix"])
check("…and the app as behind", (j["app"]["version"], j["app"]["latest"], j["app"]["outdated"]), ("0.4.0", svc.APP_VERSION, True))
ok("an app that old says nothing about the helper, and the view does not guess", j["helper"]["known"] is False and j["helper"]["on"] is None)

# ---- the fixed app says hello: it reports the overlay menu, and the helper (off) --------------------------------------

NEW = {"capabilities": [*OLD_CAPS, "overlay-menu@1"], "appVersion": svc.APP_VERSION,
       "capabilityState": {"recorder@1": {"running": False}, "call-capture@1": {"helper": False, "connected": False, "mode": "both-sides"}}}
ok("hello from the fixed app", cl.post(f"{P}/device/hello", json={"device": NEW}, headers=DEVH).json()["ok"])
j = cl.get(f"{P}/recorders").json()
check("video and audio are ready; call waits on the helper", {k: (v["ready"], codes(v)) for k, v in recs(j).items()},
      {"call": (False, ["helper-off"]), "video": (True, []), "audio": (True, [])})
ok("the helper blocker says where the switch is", "Accessibility" in recs(j)["call"]["blockers"][0]["fix"])
check("the summary counts", j["summary"].split(".")[0], "2 of 3 recorders are ready")
h = cl.get(f"{P}/recorders/helper").json()
check("GET recorders/helper: known, off, needed, with the steps", (h["known"], h["on"], h["needed"], h["ready"], len(h["steps"])), (True, False, True, False, 3))
ok("…and the plain statement of what it is", "raw call stream" in h["statement"] and "reads nothing" in h["statement"])

# speaker-mic needs no helper
cl.put(f"{P}/overlay-menu/settings", json={"callRecord": {"mode": "speaker-mic"}}, headers=PERSON)
j = cl.get(f"{P}/recorders").json()
ok("mode speaker-mic: call is ready without the helper", recs(j)["call"]["ready"] and j["helper"]["needed"] is False and j["helper"]["steps"] == [])
cl.put(f"{P}/overlay-menu/settings", json={"callRecord": {"mode": "both-sides"}}, headers=PERSON)
while cl.get(f"{P}/device/next", headers=DEVH).status_code == 200:  # the settings pushes
    pass

# Brett turns the helper on
cl.post(f"{P}/device/hello", json={"device": {**NEW, "capabilityState": {"call-capture@1": {"helper": True, "connected": True, "mode": "both-sides"}}}}, headers=DEVH)
j = cl.get(f"{P}/recorders").json()
check("helper on: all three are ready", (j["ready"], j["summary"], j["helper"]["on"], j["helper"]["steps"]), (True, "All three recorders are ready.", True, []))

# ---- a start reaches the phone as that tool, with its argument; a session still needs Brett's confirm --------------------

r = cl.post(f"{P}/overlay-menu/command", json={"command": "overlay.call-record.start"}, headers=SESSION)
check("a session cannot start a recorder without his confirm", r.json()["error"]["code"], "confirmation_required")
for cmd, args in (("overlay.call-record.start", {"mode": "speaker-mic"}), ("overlay.bg-video.start", {"camera": "front", "quality": "720p"}), ("overlay.bg-audio.start", {})):
    r = cl.post(f"{P}/overlay-menu/command", json={"command": cmd, "arguments": args}, headers=PERSON)
    ok(f"{cmd}: Brett's own press is queued", r.status_code == 200 and r.json()["ok"])
    w = cl.get(f"{P}/device/next", headers=DEVH).json()
    got = w["payload"]["arguments"]
    check(f"{cmd}: the phone gets the tool and its arguments", (w["payload"]["tool"], {k: got.get(k) for k in args}), (cmd, args))

# ---- what the phone reports shows in the view ----------------------------------------------------------------------------

AT = svc.now()
r = cl.post(f"{P}/device/overlay-menu/state", json=state(AT, bg_video=("on", "Video - 2026-12-22 10-15 - part1.mp4", "")), headers=DEVH)
check("the phone's report is taken", r.status_code, 200)
v = recs(cl.get(f"{P}/recorders").json())["video"]
check("video recording: on, its file, no blockers", (v["state"], v["recording"], v["file"], v["ready"], v["blockers"]),
      ("on", True, "Video - 2026-12-22 10-15 - part1.mp4", True, []))
cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now(), bg_audio=("on", "", "media-only")), headers=DEVH)
j = cl.get(f"{P}/recorders").json()
ok("audio recording with a caution shows the caution", recs(j)["audio"]["recording"] and "Mic track is off" in recs(j)["audio"]["caution"])
check("…and call record waits: the audio recorder holds the microphone", codes(recs(j)["call"]), ["busy"])
check("the summary names what records", j["summary"], "2 of 3 recorders are ready. Background audio is running and holds the microphone. " + REC.FIXES["busy"])
for word in ("no-call", "helper-off"):
    cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now(), call_record=("unavailable", "", word)), headers=DEVH)
    c = recs(cl.get(f"{P}/recorders").json())["call"]
    check(f"call record unavailable ({word}): the reason and its fix, once", (c["state"], codes(c), c["blockers"][0]["fix"]), ("unavailable", [word], REC.FIXES[word]))
for word in ("no-permission", "needs-phone-tap", "camera-busy"):
    cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now(), bg_video=("error", "", word)), headers=DEVH)
    v = recs(cl.get(f"{P}/recorders").json())["video"]
    check(f"video error ({word})", (v["ready"], codes(v), v["blockers"][0]["message"]), (False, [word], SNAP["reasons"][word]["label"]))
ok("every reason word of the contract that stops a recorder has a fix", all(w in REC.FIXES for w, d in SNAP["reasons"].items() if not d["caution"]))
r = cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now(), bg_video=("recording", "", "")), headers=DEVH)
check("the console refuses a state that is not the contract's (what the video recorder used to send)", r.status_code, 422)
r = cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now(), call_record=("on", "", ""), bg_audio=("on", "", "")), headers=DEVH)
check("…and call record and background audio both on", r.status_code, 422)

# ---- the phone goes quiet -------------------------------------------------------------------------------------------------

cl.post(f"{P}/device/overlay-menu/state", json=state(svc.now()), headers=DEVH)
late = REC.view(at="2099-01-01T00:00:00.000Z")
ok("offline: every recorder says the phone is offline", not late["ready"] and all("offline" in codes(x) for x in late["recorders"]) and late["stale"])
check("an unknown phone", cl.get(f"{P}/recorders?deviceId=phone-ffffffffffffffff").status_code, 404)
check("the routes only read: nothing was queued by them", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)

# ---- part 2: the phone app's source against the contract -----------------------------------------------------------------

APP = ROOT / "apps/phone-connect/app/src/main"


def src(rel: str) -> str:
    return (APP / rel).read_text("utf-8")


link = src("kotlin/ai/amberx/axf/phoneconnect/link/LinkRules.kt")
caps = re.findall(r'"([a-z-]+@\d+)"', re.search(r"val CAPABILITIES = listOf\(([^)]*)\)", link).group(1))
ok("the app reports overlay-menu@1 (without it the console refuses every recorder command)", SNAP["capability"] in caps)
ok("…and everything it reported before", all(c in caps for c in OLD_CAPS))

menu = src("java/ai/amberx/phoneconnect/overlaymenu/OverlayMenu.kt")
check("the menu's states are the contract's", re.findall(r'const val (?:OFF|STARTING|ON|ERROR|UNAVAILABLE) = "([a-z]+)"', menu), SNAP["states"])
ok("the menu turns the recorders' old words into the contract's", all(w in menu for w in ('"recording", "stopping" -> ON', '"idle", "stopped" -> OFF')))
reporter = src("java/ai/amberx/phoneconnect/overlaymenu/sync/OverlayStateReporter.kt")
ok("…at the one place every state broadcast arrives", "OverlayMenu.normalState(" in reporter and "state !in OverlayMenu.STATES" not in reporter)

# every state word a recorder puts on the STATE broadcast is a contract state
bgv = src("java/ai/amberx/phoneconnect/bgvideo/BgVideo.kt")
check("background video sends on / off / error", re.findall(r'const val STATE_[A-Z]+ = "([a-z]+)"', bgv), ["on", "off", "error"])
bga = src("kotlin/ai/amberx/axf/phoneconnect/bgaudio/BgAudioReceiver.kt")
ok("background audio sends no word of its own any more", not re.findall(r'broadcast\(ctx, "[a-z]+"', bga))
check("…only the contract's", sorted(set(re.findall(r'private const val (?:OFF|STARTING|ON|ERROR) = "([a-z]+)"', bga))), ["error", "off", "on", "starting"])
crs = src("java/ai/amberx/phoneconnect/callrecord/CallRecordState.kt")
check("call record's states are the contract's", re.findall(r'^    const val (?:OFF|STARTING|ON|ERROR|UNAVAILABLE) = "([a-z]+)"', crs, re.M), SNAP["states"])

# reason words: only the contract's
words = set(SNAP["reasons"])
sent = set()
for rel in ("java/ai/amberx/phoneconnect/callrecord/CallRecordService.kt", "java/ai/amberx/phoneconnect/bgvideo/BgVideo.kt",
            "java/ai/amberx/phoneconnect/bgvideo/BackgroundVideoService.kt", "kotlin/ai/amberx/axf/phoneconnect/bgaudio/BgAudioReceiver.kt"):
    text = src(rel)
    sent |= set(re.findall(r'word = "([a-z-]+)"', text)) | set(re.findall(r', "([a-z]+-[a-z-]+)"\)', text)) | set(re.findall(r'(?:Word = |micWord\(\): String = if \([^)]*\) )"([a-z-]+)"', text))
sent |= set(re.findall(r'const val [A-Z_]+ = "([a-z-]+)"', menu.split("object Why")[1].split("}")[0]))
check("every reason word the app sends is in the contract", sorted(sent - words), [])
ok("…and the ones the recorders need are sent", {"no-permission", "needs-phone-tap", "consent-required", "no-call", "helper-off", "busy", "camera-busy",
                                                 "speaker-off", "media-only", "far-side-dropped"} <= sent)

# settings keys: the phone reads the keys the console sends
keys = set(SNAP["settings"])
ok("call record reads the console's mode key", 'KEY_MODE = "phoneConnect.overlayMenu.callRecord.mode"' in crs and "phoneConnect.overlayMenu.callRecord.mode" in keys)
check("…with the contract's two modes, both-sides first", (re.findall(r'const val MODE_(?:BOTH_SIDES|SPEAKER_MIC) = "([a-z-]+)"', crs), "return MODE_BOTH_SIDES" in crs),
      (SNAP["settings"]["phoneConnect.overlayMenu.callRecord.mode"]["values"], True))
ok("background video reads the console's keys", 'const val PREF = "phoneConnect.overlayMenu.bgVideo."' in bgv)
read = set(re.findall(r'setting\(ctx, "([A-Za-z]+)"', bgv))
check("…every one the phone can act on", sorted(read), sorted(k.rsplit(".", 1)[1] for k in keys if ".bgVideo." in k and not k.endswith("saveLocation")))
ok("background audio reads the console's mic key", 'PREF_MIC_TOO = "phoneConnect.overlayMenu.bgAudio.micToo"' in bga and "phoneConnect.overlayMenu.bgAudio.micToo" in keys)
intents = src("java/ai/amberx/phoneconnect/overlaymenu/OverlayIntents.kt")
receiver = src("java/ai/amberx/phoneconnect/overlaymenu/sync/OverlayCommandReceiver.kt")
ok("a command's arguments (mode, camera, quality, …) reach the recorder", 'OverlayIntents.fire(ctx, item, verb, "console", args)' in receiver and "putExtra(k, v.take(40))" in intents)
ok("a start asks for a missing permission instead of failing", "OverlayPermissionActivity.ask(" in intents and "missingPermissions(" in intents)
ok("a start is refused while the recorder it excludes runs", "EXCLUDES[item.id]" in intents)

# the helper
manifest = src("AndroidManifest.xml")
m = re.search(r"<service\s+android:name=\"ai\.amberx\.phoneconnect\.callrecord\.CallCaptureHelper\"(.*?)</service>", manifest, re.S)
ok("the call-capture helper is in the manifest", m is not None)
ok("…bound only by the system, as an accessibility service", m and "android.permission.BIND_ACCESSIBILITY_SERVICE" in m.group(1)
   and "android.accessibilityservice.AccessibilityService" in m.group(1) and "@xml/call_capture_helper" in m.group(1))
cfg = src("res/xml/call_capture_helper.xml")
ok("…asking for no window content and no gestures", 'android:canRetrieveWindowContent="false"' in cfg and "canPerformGestures" not in cfg and "canRequestTouchExploration" not in cfg)
service = src("java/ai/amberx/phoneconnect/callrecord/CallRecordService.kt")
ok("Record call answers helper-off when the helper is off, and no-call with no call", 'word = "helper-off"' in service and 'word = "no-call"' in service and "CallCaptureHelper.enabled(this)" in service)
ok("the phone tells the console whether the helper is on", '"call-capture@1"' in src("kotlin/ai/amberx/axf/phoneconnect/watch/Recorder.kt") and '"call-capture@1"' in receiver)
strings = src("res/values/strings_callrecord.xml")
used = set(re.findall(r"R\.string\.(callrecord_[a-z_]+|callcapture_[a-z_]+)", service)) | set(re.findall(r"@string/(callcapture_[a-z_]+)", manifest + cfg))
check("every string the call recorder uses exists", sorted(n for n in used if f'name="{n}"' not in strings), [])
ok("the permission prompt screen is in the manifest", "ai.amberx.phoneconnect.overlaymenu.OverlayPermissionActivity" in manifest)
ids = {rel: re.search(r"private const val NOTE = (\d+)", src(rel)).group(1) for rel in (
    "java/ai/amberx/phoneconnect/callrecord/CallRecordService.kt", "java/ai/amberx/phoneconnect/bgvideo/BackgroundVideoService.kt")}
ok("call record and background video no longer share a notification id", len(set(ids.values())) == 2)

if failed:
    print(f"recorders: {len(failed)} FAILED, {passed} passed")
    for f in failed:
        print("  ✗", f)
    sys.exit(1)
print(f"recorders: {passed} checks passed")
