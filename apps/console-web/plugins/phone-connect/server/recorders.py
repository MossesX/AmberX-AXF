"""The phone's recorders in one answer (recorders@1): are the call recorder, the video recorder and the audio recorder
ready to record right now, and when one is not, what exactly is in the way and how it is cleared.

Why this exists (Dec 22 2026): all three recorders were on the overlay menu and none could be started from the console.
The phone's app never reported the capability `overlay-menu@1`, so the link refused every overlay.* command with
"install the current app" while the app was the current one; the video and audio recorders reported states the menu
dropped; and Record call's default mode needed a helper the app did not have. Each of those looked the same from the
console: a button that did nothing. This view names the cause instead.

Nothing here starts or stops a recorder: that stays overlay-menu@1's command route (POST overlay-menu/command, confirm
policy on a start), the phone's own menu and the voice phrases. These routes only read.

  GET recorders            every recorder: its live state, whether it is ready, what blocks it (with the fix), what it
                           needs on the phone, the commands that drive it; the phone and its app version; the helper
  GET recorders/helper     the call-capture helper: on or off, whether it is needed, the steps to turn it on

A blocker is {code, message, fix}; codes: unpaired, app-old, offline, helper-off, helper-unknown, busy, and the
contract's reason words for a recorder that reported `error` or `unavailable` (no-permission, needs-phone-tap,
consent-required, no-call, camera-busy, storage-full, service-killed, not-supported, failed).
"""
# ruff: noqa: N803 — deviceId is the query parameter's name on the wire
from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from . import call_recorder_helper as helper
from . import overlay_menu as OV
from . import service as svc

router = APIRouter()
TAG = "recorders@1"

# id → the overlay item that does the work, and what it records in plain words
RECORDERS: dict[str, dict[str, str]] = {
    "call": {"item": "call-record", "label": "Call recorder",
             "records": "A phone call: both sides with the call-capture helper on, else your voice and the other person on speakerphone."},
    "video": {"item": "bg-video", "label": "Video recorder",
              "records": "Video from the phone's camera with sound; it keeps recording with the screen off."},
    "audio": {"item": "bg-audio", "label": "Audio recorder",
              "records": "What the phone plays, with your microphone on a second track when \"Record my mic too\" is on."},
}

# how each reason a recorder can report is cleared, in plain words
FIXES: dict[str, str] = {
    "no-permission": "Press the recorder on the phone's overlay menu: Android asks for the permission there. Allow it.",
    "needs-phone-tap": "Android starts a camera or microphone recording only from a tap on the phone: press it on the phone's overlay menu.",
    "consent-required": "Answer Android's \"record or cast\" prompt on the phone with Start now.",
    "no-call": "Record call works during a call: start it once the call is up.",
    "helper-off": helper.STEPS[0] + " " + helper.STEPS[1],
    "busy": "Stop the other recording that holds the microphone, then start this one.",
    "camera-busy": "Close the app that is using the camera, then start again.",
    "storage-full": "Free some storage on the phone, then start again.",
    "service-killed": "Android stopped the recording. Start it again; keep Phone Connect out of battery optimisation so it stays.",
    "not-supported": "This phone's Phone Connect app cannot do this: install the current app.",
    "failed": "Start it again from the phone's overlay menu; if it fails again the menu row says why.",
}


def _blocker(code: str, message: str, fix: str) -> dict[str, str]:
    return {"code": code, "message": message, "fix": fix}


def _phone_blockers(phone: dict[str, Any], device: dict | None, release: dict[str, Any]) -> list[dict[str, str]]:
    """What stops every recorder at once: no phone, an app that does not carry the overlay menu's link, or a phone that is offline."""
    if not phone["paired"]:
        return [_blocker("unpaired", "No phone is paired with this console.", "Pair the phone: Settings → Plugins → Phone Connect → New code, then type it in the Phone Connect app.")]
    out = []
    name = phone["name"] or "The phone"
    if not phone["capable"]:
        has = str((device or {}).get("appVersion") or "an old version")
        out.append(_blocker("app-old", f"{name}'s Phone Connect app ({has}) does not report the overlay menu ({OV.reg()['capability']}), so the console "
                            "refuses every recorder command before it reaches the phone.",
                            f"Install Phone Connect {release['version']} or newer on the phone: {release['where']}."))
    if not phone["online"]:
        out.append(_blocker("offline", f"{name} is {phone['presence']}: a command cannot reach it now.",
                            "Open Phone Connect on the phone and switch Watch on; it reconnects by itself when the phone is back on a network."))
    return out


def view(device_id: str = "", at: str = "") -> dict[str, Any]:
    """Every recorder with its state, readiness and blockers. `ready` (top) = all three are; `summary` is the one line."""
    at = at or svc.now()
    menu = OV.menu(device_id, at)
    device = svc.device_or_fail(device_id) if device_id else svc.default_device()
    release = svc.app_release()
    phone = menu["phone"]
    mode = menu["settings"]["callRecord"]["mode"]
    hp = helper.status(device, mode)
    rows = {row["id"]: row for row in menu["items"]}
    shared = _phone_blockers(phone, device, release)
    reg = OV.reg()
    out = []
    for rid, df in RECORDERS.items():
        row = rows.get(df["item"])
        item = reg["items"].get(df["item"]) or {}
        blockers = list(shared)
        state = row["state"] if row else "unavailable"
        if row is None:
            blockers.append(_blocker("not-supported", f"{df['label']} is not on this console's overlay menu.", FIXES["not-supported"]))
        elif state in ("error", "unavailable") and not any(b["code"] == "app-old" for b in shared):
            word = row["reason"] or ("failed" if state == "error" else "not-supported")
            blockers.append(_blocker(word, row["reasonLabel"] or word, FIXES.get(word, FIXES["failed"])))
        if rid == "call" and hp["needed"] and phone["paired"] and phone["capable"] and not any(b["code"] == "helper-off" for b in blockers):
            if not hp["known"]:
                blockers.append(_blocker("helper-unknown", hp["message"], f"Install Phone Connect {release['version']} or newer on the phone: {release['where']}."))
            elif not hp["on"]:
                blockers.append(_blocker("helper-off", hp["message"], FIXES["helper-off"]))
        for other in (row or {}).get("excludes") or []:
            if (rows.get(other) or {}).get("state") in ("on", "starting") and state not in ("on", "starting"):
                blockers.append(_blocker("busy", f"{rows[other]['name']} is running and holds the microphone.", FIXES["busy"]))
        recording = state == "on"
        fg = item.get("foreground") or {}
        out.append({"id": rid, "item": df["item"], "label": df["label"], "records": df["records"], "state": state, "recording": recording,
                    "since": (row or {}).get("since", ""), "file": (row or {}).get("file", ""),
                    "caution": (row or {}).get("reasonLabel", "") if (row or {}).get("caution") else "",
                    "shown": bool((row or {}).get("shown")), "ready": recording or not blockers, "blockers": [] if recording else blockers,
                    "needs": {"permissions": list(fg.get("permissions") or []), "notification": bool(fg.get("notification")),
                              "settings": list(item.get("settings") or [])},
                    "commands": dict((row or {}).get("commands") or {})})
    ready = [r for r in out if r["ready"]]
    if len(ready) == len(out):
        summary = "All three recorders are ready." if not any(r["recording"] for r in out) else \
            "Recording: " + ", ".join(r["label"].lower() for r in out if r["recording"]) + "."
    else:
        first = next(b for r in out if not r["ready"] for b in r["blockers"])
        summary = f"{len(ready)} of {len(out)} recorders are ready. {first['message']} {first['fix']}"
    return {"ok": True, "$axf": TAG, "at": at, "ready": len(ready) == len(out), "summary": summary, "phone": phone,
            "app": {"version": str((device or {}).get("appVersion") or ""), "latest": release["version"], "outdated": svc.app_outdated(device),
                    "where": release["where"]},
            "reported": menu["reported"], "stateAt": menu["stateAt"], "stale": menu["stale"], "recorders": out, "helper": hp}


def helper_view(device_id: str = "", at: str = "") -> dict[str, Any]:
    at = at or svc.now()
    device = svc.device_or_fail(device_id) if device_id else svc.default_device()
    return {"ok": True, "$axf": "call-capture-helper@1", "at": at, "phone": OV.phone_view(device, at),
            **helper.status(device, OV.settings()["callRecord"]["mode"])}


def _answer(fn: Any, *a: Any) -> Any:
    try:
        return fn(*a)
    except svc.PhoneError as e:
        return JSONResponse({"ok": False, "error": e.err}, status_code=OV.HTTP.get(e.err["code"], 400))


@router.get("/recorders")
def get_recorders(deviceId: str = "") -> Any:
    """The call, video and audio recorder: state, ready or not, what blocks each and how to clear it."""
    return _answer(view, deviceId)


@router.get("/recorders/helper")
def get_recorders_helper(deviceId: str = "") -> Any:
    """The call-capture helper: on or off, needed or not, the steps to turn it on."""
    return _answer(helper_view, deviceId)
