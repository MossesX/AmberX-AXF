"""Overlay menu (overlay-menu@1) routes of the Phone Connect plugin, driven end to end in a throwaway data dir.

    python apps/console-web/plugins/phone-connect/test_overlay_menu.py

Covers /api/plugins/phone-connect/overlay-menu: GET (items with live state), GET/PUT settings (round trip; an item id
the console does not know is kept), POST state from the paired phone (device token only), POST command for every
overlay.* command (queued on the existing Phone Connect link and handed to the phone as that tool), the plain
"phone offline" error, and GET capabilities (the call-record statement). Command, item and setting names come from
framework/schemas/overlay-menu.json (the snapshot of framework/core/overlay-menu.mjs), so a renamed contract fails here.

Assertions read the answers loosely where the shape is the server's choice (an `items` list may sit at the top or
under `menu` / `state`), and exactly where the contract fixes it (names, states, files, kept ids, the offline error).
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
ROOT = HERE.parents[3]
sys.path[:0] = [str(HERE / "server"), str(ROOT / "apps/console-web/server"), str(ROOT / "framework/python")]

passed = 0
failed: list[str] = []


def check(name: str, got, want) -> None:
    global passed
    if got == want:
        passed += 1
    else:
        failed.append(f"{name}\n    got  {json.dumps(got, default=str)[:600]}\n    want {json.dumps(want, default=str)[:600]}")


def ok(name: str, cond) -> None:
    check(name, bool(cond), True)


if not (HERE / "server/overlay_menu.py").exists():
    print("overlay-menu: SKIPPED, server/overlay_menu.py is not on this branch (the API step lands it)")
    sys.exit(0)

# ---- the contract's names (snapshot of framework/core/overlay-menu.mjs; fallback: the names fixed by the build) ------

SNAP_PATH = ROOT / "framework/schemas/overlay-menu.json"
SNAP = json.loads(SNAP_PATH.read_text()) if SNAP_PATH.exists() else {}
BUILD_COMMANDS = ["overlay.menu.open", "overlay.mic.mute", "overlay.mic.unmute", "overlay.mic.toggle",
                  "overlay.call-record.start", "overlay.call-record.stop", "overlay.bg-video.start",
                  "overlay.bg-video.stop", "overlay.bg-audio.start", "overlay.bg-audio.stop"]
COMMANDS: list[str] = list((SNAP.get("commands") or {}).keys()) or BUILD_COMMANDS
ITEM_IDS: list[str] = list((SNAP.get("items") or {}).keys()) or ["mic-mute", "call-record", "bg-video", "bg-audio"]
check("contract names agree with the build", sorted(COMMANDS), sorted(BUILD_COMMANDS))
check("contract items agree with the build", ITEM_IDS, ["mic-mute", "call-record", "bg-video", "bg-audio"])

# ---- a throwaway console: same env as test.py, the plugin's routers behind a stand-in for main.py's auth -------------

TMP = tempfile.mkdtemp(prefix="phone-connect-overlay-test-")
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
ok("the server entry loads the overlay menu module", "axf_console_plugins.phone_connect.overlay_menu" in sys.modules)

BRETT = wall.Caller("brett", "admin", frozenset({"*"}), "session")
HOST = "console.test"
app = FastAPI()


@app.middleware("http")
async def who(request: Request, call_next):
    """`x-test-person: 1` = the wall's admin browser, else the console token (as test_server.py)."""
    request.state.axf_user = BRETT if request.headers.get("x-test-person") == "1" else wall.TOKEN_CALLER
    return await call_next(request)


app.include_router(pc.router, prefix="/api/plugins/phone-connect")
app.include_router(pc.device_router, prefix="/api/plugins/phone-connect/device")
for extra in ("overlay_router", "overlay_device_router"):  # in case the API step mounts its own routers
    r_ = getattr(pc, extra, None)
    if r_ is not None:
        app.include_router(r_, prefix="/api/plugins/phone-connect" + ("/device" if "device" in extra else ""))
cl = TestClient(app, base_url=f"https://{HOST}")
P = "/api/plugins/phone-connect"
OM = f"{P}/overlay-menu"
PERSON = {"x-test-person": "1", "origin": f"https://{HOST}"}
SESSION = {"x-axf-session": "axf-build-test", "x-axf-via": "cli"}
DEV = {"deviceId": "phone-0123456789abcdef", "name": "samsung SM-S948U", "app": "phone-connect-droid", "appVersion": "1.1.0",
       "platform": "android", "capabilities": ["open-url@1", "notify@1", "approvals@1", "recorder@1", "voice@1", "overlay-menu@1"]}
# The server refuses overlay commands to a phone that does not report overlay-menu@1, so the test phone reports it.
APPROVAL = "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"


def body(r) -> dict:
    try:
        j = r.json()
    except ValueError:
        return {}
    return j if isinstance(j, dict) else {"_": j}


def err_code(j: dict) -> str:
    e = j.get("error")
    return str(e.get("code", "")) if isinstance(e, dict) else str(e or "")


def items_of(j) -> list[dict]:
    """The first list of item records (dicts with an `id`, one of them mic-mute) anywhere in the answer."""
    if isinstance(j, list):
        if j and all(isinstance(x, dict) and "id" in x for x in j) and any(x.get("id") == "mic-mute" for x in j):
            return j
        for x in j:
            got = items_of(x)
            if got:
                return got
    elif isinstance(j, dict):
        for k in ("items", "menu", "state", "rows", "settings"):
            if k in j:
                got = items_of(j[k])
                if got:
                    return got
        for v in j.values():
            got = items_of(v)
            if got:
                return got
    return []


def settings_of(j: dict) -> dict:
    s = j.get("settings", j)
    return s if isinstance(s, dict) else {}


def setting(s: dict, path: str):
    """Reads `callRecord.mode` from the nested object or the flat `phoneConnect.overlayMenu.*` key."""
    flat = s.get(f"phoneConnect.overlayMenu.{path}")
    if flat is not None:
        return flat
    cur = s.get("overlayMenu", s) if isinstance(s.get("overlayMenu"), dict) else s
    for part in path.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def item(j, iid: str) -> dict:
    return next((x for x in items_of(j) if x.get("id") == iid), {})


def offline(j: dict) -> bool:
    text = json.dumps(j).lower()
    return j.get("ok") is not True and ("offline" in text or "not paired" in text or "no phone" in text)


# ---- before any phone: items, capabilities, and the plain offline error ------------------------------------------------

r = cl.get(OM)
j = body(r)
check("GET overlay-menu answers", r.status_code, 200)
check("GET overlay-menu lists every registered item in order", [x["id"] for x in items_of(j)][:4], ITEM_IDS)
ok("with no phone every item reads off or unavailable", all(x.get("state", "off") in ("off", "unavailable") for x in items_of(j)))

r = cl.get(f"{OM}/capabilities")
cap = body(r)
txt = json.dumps(cap).lower()
check("GET capabilities answers", r.status_code, 200)
ok("capabilities: call record names the speaker", "speaker" in txt)
ok("capabilities: says what it cannot record", any(w in txt for w in ("cannot", "can't", "can not", "does not", "not recorded")))
ok("capabilities: Brett's own voice is recorded", "voice" in txt or "microphone" in txt or "mic" in txt)
ok("capabilities: Record call captures both sides with our own helper, no outside app", "both" in txt and ("our own" in txt or "helper" in txt) and "cube" in txt)
ok("capabilities: screen-off recording names the notification", "notification" in txt or "foreground" in txt)

r = cl.post(f"{OM}/command", json={"command": "overlay.mic.mute"}, headers=SESSION)
j = body(r)
ok("a command with no phone is refused", r.status_code >= 400 or j.get("ok") is False)
ok("…with a plain 'phone offline' error", offline(j))

# ---- pair a phone the way test_server.py does, and say hello -----------------------------------------------------------

code = cl.post(f"{P}/pair/start", headers=SESSION).json()["pairing"]["code"]
_claim = body(cl.post(f"{P}/pair/confirm", json={"code": code, "device": DEV}, headers=PERSON))
if "token" not in _claim:
    print("overlay-menu: could not pair the test phone:", json.dumps(_claim)[:400])
    sys.exit(1)
TOKEN = _claim["token"]
DEVH = {"authorization": f"Bearer {TOKEN}", "x-axpp": "axpp@1"}
h = body(cl.post(f"{P}/device/hello", json={"device": {"capabilityState": {"recorder@1": {"running": False}}}}, headers=DEVH))
ok("the phone is linked", h.get("ok"))
check("nothing queued yet", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)

# ---- settings round trip ----------------------------------------------------------------------------------------------

r = cl.get(f"{OM}/settings")
s0 = settings_of(body(r))
check("GET settings answers", r.status_code, 200)
check("default call record mode: both sides (our own capture)", setting(s0, "callRecord.mode"), "both-sides")
check("default background video camera", setting(s0, "bgVideo.camera"), "back")
check("default background video resolution", setting(s0, "bgVideo.quality"), "1080p")
check("default background video frame rate", setting(s0, "bgVideo.fps"), "30")
check("default background audio format", setting(s0, "bgAudio.format"), "m4a")
check("background audio records the mic too by default", setting(s0, "bgAudio.micToo"), True)
check("default rows: the four items, all shown", [(x["id"], x.get("shown", True)) for x in items_of(s0)][:4],
      [(i, True) for i in ITEM_IDS])

NEW = {"items": [{"id": "bg-audio", "shown": True}, {"id": "mic-mute", "shown": False}, {"id": "flashlight", "shown": True}],
       "callRecord": {"mode": "speaker-mic"}, "bgVideo": {"camera": "front", "quality": "4k", "fps": "60", "orientation": "landscape"},
       "bgAudio": {"micToo": False, "format": "wav"}}
r = cl.put(f"{OM}/settings", json=NEW, headers=PERSON)
check("PUT settings saves", (r.status_code, body(r).get("ok", True)), (200, True))
s1 = settings_of(body(cl.get(f"{OM}/settings")))
ids = [x["id"] for x in items_of(s1)]
check("saved order leads", ids[:2], ["bg-audio", "mic-mute"])
ok("an item id the console does not know is kept", "flashlight" in ids)
check("…in its place", ids.index("flashlight") if "flashlight" in ids else -1, 2)
ok("registered items the list lacked are appended", all(i in ids for i in ITEM_IDS))
check("hidden stays hidden", next((x.get("shown") for x in items_of(s1) if x["id"] == "mic-mute"), None), False)
check("call record mode round trips", setting(s1, "callRecord.mode"), "speaker-mic")
check("camera round trips", setting(s1, "bgVideo.camera"), "front")
check("resolution round trips", setting(s1, "bgVideo.quality"), "4k")
check("frame rate round trips", setting(s1, "bgVideo.fps"), "60")
check("orientation round trips", setting(s1, "bgVideo.orientation"), "landscape")
check("audio format round trips", setting(s1, "bgAudio.format"), "wav")
check("mic-too round trips", setting(s1, "bgAudio.micToo"), False)

r = cl.put(f"{OM}/settings", json={"callRecord": {"mode": "line-in"}}, headers=PERSON)
ok("a call record mode outside the list is refused", r.status_code >= 400 or body(r).get("ok") is False)
check("…and nothing changed", setting(settings_of(body(cl.get(f"{OM}/settings"))), "callRecord.mode"), "speaker-mic")
cl.put(f"{OM}/settings", json={**NEW, "callRecord": {"mode": "speaker-mic"}, "bgAudio": {"micToo": True}}, headers=PERSON)

# ---- state from the phone ---------------------------------------------------------------------------------------------

AT = "2026-12-06T15:00:05Z"
STATE = {"$axf": "overlay-menu@1", "at": AT, "open": True, "items": [
    {"id": "mic-mute", "state": "on", "since": "2026-12-06T15:00:00Z", "file": "", "reason": ""},
    {"id": "call-record", "state": "on", "since": "2026-12-06T15:00:00Z", "file": "recordings/call-150000.m4a", "reason": "speaker-off"},
    {"id": "bg-video", "state": "unavailable", "since": "", "file": "", "reason": "no-permission"},
    {"id": "bg-audio", "state": "off", "since": "", "file": "", "reason": ""},
    {"id": "flashlight", "state": "off", "since": "", "file": "", "reason": ""}]}
# The phone's own report (OverlayStateReporter): {protocol, deviceId, menu, item}; `state` carries the same record.
REPORT = {"protocol": "overlay-menu@1", "deviceId": DEV["deviceId"], "menu": STATE, "state": STATE,
          "item": STATE["items"][1]}

r = cl.post(f"{OM}/state", json=REPORT, headers=SESSION)
ok("the console token cannot post phone state", r.status_code in (401, 403) or body(r).get("ok") is False)
r = cl.post(f"{OM}/state", json=REPORT, headers={"x-axpp": "axpp@1", "authorization": "Bearer tok_" + "z" * 32})
ok("a wrong device token cannot post phone state", r.status_code in (401, 403) or body(r).get("ok") is False)
r = cl.post(f"{OM}/state", json=REPORT, headers=DEVH)
if r.status_code in (404, 405):  # mounted on the device router instead
    r = cl.post(f"{P}/device/overlay-menu/state", json=REPORT, headers=DEVH)
check("the paired phone posts its state", (r.status_code, body(r).get("ok", True)), (200, True))
j = body(cl.get(OM))
check("mic-mute reads on", item(j, "mic-mute").get("state"), "on")
check("call-record reads on with its file", (item(j, "call-record").get("state"), item(j, "call-record").get("file")),
      ("on", "recordings/call-150000.m4a"))
check("…and its caution", item(j, "call-record").get("reason"), "speaker-off")
check("bg-video reads unavailable with why", (item(j, "bg-video").get("state"), item(j, "bg-video").get("reason")),
      ("unavailable", "no-permission"))
# an id this console does not know stays in the stored state and is not drawn (OVERLAY-MENU.md; server/test_overlay_menu.py)
ok("an item the console does not know is not drawn from the phone's report", not item(j, "flashlight"))

BAD = {**REPORT, "menu": {**STATE, "items": [{"id": "mic-mute", "state": "recording"}]}, "state": None, "item": None}
BAD["state"] = BAD["menu"]
r = cl.post(f"{OM}/state", json=BAD, headers=DEVH)
if r.status_code in (404, 405):
    r = cl.post(f"{P}/device/overlay-menu/state", json=BAD, headers=DEVH)
ok("a state word outside the contract is refused", r.status_code >= 400 or body(r).get("ok") is False)
check("…and the last good state stays", item(body(cl.get(OM)), "mic-mute").get("state"), "on")

# ---- every command is queued on the Phone Connect link and reaches the phone as that tool ------------------------------

# a settings save pushes overlay.settings.sync to the phone (the app pulls its settings on it): collect those first
while (w := cl.get(f"{P}/device/next", headers=DEVH)).status_code == 200:
    check("only settings syncs wait before the commands", (body(w).get("payload") or {}).get("tool"), "overlay.settings.sync")

for name in COMMANDS:
    r = cl.post(f"{OM}/command", json={"command": name}, headers=SESSION)
    j = body(r)
    if err_code(j) == "confirmation_required":  # recorder starts are confirm: the caller names the approval
        r = cl.post(f"{OM}/command", json={"command": name, "approvalId": APPROVAL}, headers=SESSION)
        j = body(r)
    ok(f"{name} is accepted", r.status_code == 200 and j.get("ok") is True)
    cmd = j.get("command") if isinstance(j.get("command"), dict) else {}
    ok(f"{name} is queued", (cmd.get("status") in ("queued", "sent", None)) and (j.get("id") or cmd.get("id")))
    w = cl.get(f"{P}/device/next", headers=DEVH)
    wj = body(w)
    check(f"{name} reaches the phone", w.status_code, 200)
    tool = (wj.get("payload") or {}).get("tool")
    ok(f"{name} arrives as its own tool", tool == name or name in json.dumps(wj))
    cid = wj.get("id")
    if cid:
        cl.post(f"{P}/device/ack", json={"protocol": "axpp@1", "correlationId": cid, "status": "shown"}, headers=DEVH)
        cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": cid,
                                            "payload": {"state": STATE}}, headers=DEVH)
check("each command was sent once", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)

r = cl.post(f"{OM}/command", json={"command": "overlay.call-record.start", "arguments": {"mode": "both-sides"},
                                   "approvalId": APPROVAL}, headers=SESSION)
j = body(r)
ok("call record start may carry the mode", j.get("ok") is True)
w = body(cl.get(f"{P}/device/next", headers=DEVH))
ok("…and the phone gets it", "both-sides" in json.dumps(w))
if w.get("id"):
    cl.post(f"{P}/device/answer", json={"protocol": "axpp@1", "kind": "result", "correlationId": w["id"], "payload": {}}, headers=DEVH)

for bad, why in ((({"command": "overlay.selfdestruct"}), "an unknown command is refused"),
                 (({"command": "overlay.bg-audio.start", "arguments": {"micToo": True}, "approvalId": APPROVAL}),
                  "no command can carry micToo (Brett's setting only)"),
                 (({"command": "overlay.call-record.start", "arguments": {"mode": "line-in"}, "approvalId": APPROVAL}),
                  "a mode outside the list is refused")):
    r = cl.post(f"{OM}/command", json=bad, headers=SESSION)
    ok(why, r.status_code >= 400 or body(r).get("ok") is False)
check("refused commands queue nothing", cl.get(f"{P}/device/next", headers=DEVH).status_code, 204)

# ---- the phone goes away: the same plain error ------------------------------------------------------------------------

cl.post(f"{P}/devices/{DEV['deviceId']}/revoke", headers=PERSON)
r = cl.post(f"{OM}/command", json={"command": "overlay.mic.toggle"}, headers=SESSION)
ok("after the phone is revoked a command gets 'phone offline'", offline(body(r)))

if failed:
    print(f"overlay-menu: {len(failed)} FAILED, {passed} passed")
    for f in failed:
        print("  ✗", f)
    sys.exit(1)
print(f"overlay-menu: {passed} checks passed")
