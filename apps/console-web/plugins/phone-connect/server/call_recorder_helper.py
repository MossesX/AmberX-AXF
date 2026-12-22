"""The call-capture helper as the console sees it (capabilityState `call-capture@1`).

Record call's default mode, both-sides, needs a helper on the phone: an Android accessibility service inside the Phone
Connect app ("Phone Connect call capture", apps/phone-connect … callrecord/CallCaptureHelper.kt). During a phone call
Android silences the microphone for ordinary apps; it keeps it open for an app whose accessibility service is switched
on, so with the helper on the call recorder keeps hearing the call without the speakerphone. The helper asks for no
window content and no gestures. Only Brett can switch it on, in Android's own settings: no app and no console command
can do it for him, so this module only reads what the phone reports and says what to do.

The phone reports `{helper, connected, mode}` under `call-capture@1` when it says hello and with every overlay command's
answer. A phone whose app is older than the helper reports nothing: `known` is false and the answer says to update.
"""
from __future__ import annotations

from typing import Any

CAPABILITY = "call-capture@1"
LABEL = "Phone Connect call capture"
MODE_BOTH = "both-sides"
MODE_SPEAKER = "speaker-mic"

STEPS = [
    "On the phone, open Settings → Accessibility → Installed apps.",
    f'Tap "{LABEL}" and turn it on. Android asks once; allow it.',
    "During a call, press Record call on the overlay menu (or say \"record this call\").",
]
STATEMENT = ("The helper is the piece Record call needs to record both sides. During a call Android mutes the microphone for apps; with the "
             "helper on it stays open, so the recording has your voice and the other person without the speakerphone. It reads nothing on "
             "the screen and presses nothing. Android gives no app the raw call stream, so how clearly the other person comes through "
             "depends on the phone; when the recording goes silent the menu says so (far side dropped) and the speaker brings it back.")


def reported(device: dict | None) -> dict[str, Any] | None:
    """What the phone last said about the helper, or None when it never has (not paired, or an app without the helper)."""
    raw = ((device or {}).get("capabilityState") or {}).get(CAPABILITY)
    return raw if isinstance(raw, dict) and isinstance(raw.get("helper"), bool) else None


def status(device: dict | None, mode: str) -> dict[str, Any]:
    """{known, on, connected, needed, ready, mode, phoneMode, message, steps, statement}. `needed` = the console's call
    record mode is both-sides; `ready` = a call can be recorded in that mode as far as the helper goes."""
    rep = reported(device)
    known = rep is not None
    on = bool(rep and rep["helper"])
    needed = mode == MODE_BOTH
    if not needed:
        message = "Record call is set to speaker and mic: no helper is needed. The other person is recorded only on speakerphone."
    elif not device:
        message = "No phone is paired, so the helper cannot be checked."
    elif not known:
        message = "This phone's Phone Connect app has not reported the helper: it is older than the helper. Install the current app."
    elif on:
        message = f'"{LABEL}" is on: Record call records both sides.'
    else:
        message = f'"{LABEL}" is off on the phone. Turn it on to record both sides; until then Record call answers helper-off.'
    return {"capability": CAPABILITY, "label": LABEL, "known": known, "on": on if known else None,
            "connected": bool(rep and rep.get("connected") is True), "needed": needed, "ready": (not needed) or on,
            "mode": mode, "phoneMode": str(rep.get("mode") or "") if rep else "", "message": message,
            "steps": [] if (on or not needed) else list(STEPS), "statement": STATEMENT}
