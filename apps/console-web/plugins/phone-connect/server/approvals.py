"""Approvals pop up on the phone (Brett, Nov 20 2026), with the console closed.

The console's banner and Approvals screen read axHub's approvals feed from Brett's browser, so nothing saw a new approval
while no console was open. This watcher runs in the console server instead: every few seconds, while a paired phone is
online and the Approval prompts switch is on, it reads the same feed through the approvals relay (capability
approvals-relay@1, the console's own owner sign-in to the hub) and queues one `approval` command per new approval or
veto countdown. The phone shows a high-priority notification with Approve and Deny on it.

Nothing here decides. The command only *shows* the prompt (phone-connect@1: a command never carries a decision); the
decision is Brett's tap on the phone, arriving over the device token and checked personOnly by the engine before the
relay passes it to the hub (service.take_reply → relay_decision).

Each approval is a pop-up (popup@1, popups.py): `from_feed` makes its spec, `raise_popup` sends the same approval.show
the phone has always had and records it; the tap still goes through the relay, and the pop-up records the answer.

One prompt per approval: `approvals.json` remembers what was pushed. A prompt whose command failed before Brett saw it
(the phone dropped off, the ttl ran out) is sent again while the approval still waits, at most MAX_PUSHES times.

Reading the feed needs the console's axHub owner sign-in, or (Brett, Dec 20 2026: every approval and veto pops in the
phone's overlay) Brett's console browser reading it: the approvals relay then answers with that browser's last read
(`via: "browser"`, fresh for a few seconds). Such an approval pops only in the overlay (its page decides through his
own signed-in browser); the phone's native prompt is left out, since its tap needs the owner sign-in to reach the hub.
With neither the watcher sees nothing (`no_credential`, shown in the settings tab); Brett sets the sign-in there with
his own tap (service.set_hub_signin: the console's credential store, never plugin data or chat).
"""
from __future__ import annotations

import os
import threading
import time
from typing import Any

from . import engine as E
from . import popups as P
from . import service as svc
from . import store as S

POLL_S = 5.0  # the same beat the console banner reads the feed at (lib-approvals APPROVALS_POLL_MS)
MAX_PUSHES = 3
FORGET_S = 86400  # an approval gone from the feed this long is dropped from approvals.json
BY = {"kind": "service", "who": "approvals", "via": "hub"}
# the hub's words → the prompt's actions live in popups.py now (popup@1): an approval is one kind of pop-up
PLAIN_ACTIONS = P.PLAIN_ACTIONS
VETO_ACTIONS = P.VETO_ACTIONS


def arguments(item: dict[str, Any]) -> dict[str, Any]:
    """One feed item (approvals-relay@1 `pending()`) → the `approval` command's arguments (through its pop-up)."""
    return P.approval_arguments(P.from_feed(item))


def ttl(item: dict[str, Any], at: str) -> int:
    """How long the prompt may be answered: a running countdown's seconds, else until the approval expires (≤ 1 h)."""
    return P._ttl(item, at)  # noqa: SLF001


def tick(at: str = "") -> dict[str, Any]:
    """One pass: read what waits, push what the phone has not been shown. Never raises; says what it did."""
    at = at or svc.now()
    if not S.feature_on("approval"):
        return _note({"ok": True, "watching": False, "message": "Approval prompts are switched off."}, at)
    d = svc.default_device()
    if not d or not E.is_online(d, at):
        return _note({"ok": True, "watching": False, "message": "No phone is online, so approvals wait in the console's Approvals screen."}, at)
    relay = svc._relay()  # noqa: SLF001
    if relay is None or not hasattr(relay, "pending"):
        return _note({"ok": False, "watching": False, "code": "unavailable", "message": "The approvals banner plugin is off, so the console can't read what waits on axHub."}, at)
    owner = (d.get("owner") or {}).get("who", "") if isinstance(d.get("owner"), dict) else ""
    try:
        feed = relay.pending(owner)
    except Exception as e:  # noqa: BLE001 — a relay that throws never stops the watcher
        feed = {"ok": False, "code": "unexpected", "message": f"The approvals relay failed ({type(e).__name__})."}
    if not feed.get("ok"):
        return _note({"ok": False, "watching": False, "code": feed.get("code", "unexpected"), "message": _why(feed)}, at)
    via = "browser" if feed.get("via") == "browser" else "owner"
    items = [{**i, "via": via} for i in feed.get("items") or [] if isinstance(i, dict) and E.is_uuid(i.get("id"))]
    pushed_now: list[str] = []
    errors: list[str] = []
    with S.LOCK:
        state = S.approvals()
        pushed: dict[str, Any] = state["pushed"]
        waiting = {i["id"] for i in items}
        for i in items:
            rec = pushed.get(i["id"])
            if rec and not _again(rec):
                rec["seenAt"] = at
                continue
            try:
                p = P.raise_popup(P.from_feed(i, at), BY, d["deviceId"], at=at)
            except svc.PhoneError as e:
                errors.append(e.err["message"])
                continue
            if not p["delivery"].get("ok"):
                errors.append(p["delivery"]["message"])  # offline, feature off, an old app: tried again on the next pass
                P.cancel(p["id"], BY, at)
                continue
            pushed[i["id"]] = {"at": at, "seenAt": at, "commandId": p["delivery"]["commandId"], "popupId": p["id"], "kind": i.get("kind", "approval"), "pushes": int((rec or {}).get("pushes") or 0) + 1}
            pushed_now.append(i["id"])
        for aid, rec in pushed.items():
            # decided somewhere else (axHub, the console, the countdown): its pop-up closes instead of asking on
            if aid not in waiting and rec.get("popupId") and not rec.get("closed"):
                P.gone(rec["popupId"], at)
                rec["closed"] = True
        for aid in [a for a, rec in pushed.items() if a not in waiting and (E.ms(at) - E.ms(rec.get("seenAt") or rec["at"])) / 1000 > FORGET_S]:
            del pushed[aid]
        S.save_approvals({"pushed": pushed})
    for aid in pushed_now:
        S.log({"at": at, "op": "approval-push", "approvalId": aid})
    return _note({"ok": not errors, "watching": True, "via": via, "waiting": len(items), "pushed": pushed_now, "page": P.approvals_page(),
                  "message": errors[0] if errors else f"{len(items)} waiting on axHub, {len(pushed_now)} new on the phone."}, at)


def _why(feed: dict[str, Any]) -> str:
    """Why the feed could not be read, with where to fix it when it is the missing sign-in."""
    if feed.get("code") == "no_credential":
        return ("The console has no axHub owner sign-in and no console browser is reading the approvals, so it can't see what waits on axHub. "
                f"Open the console in your browser, or set the sign-in in {svc.SIGNIN_WHERE} (axHub sign-in).")
    return str(feed.get("message") or "The hub's approvals could not be read.")[:300]


def _again(rec: dict[str, Any]) -> bool:
    """Push once more? Only when the last prompt failed before it was answered and the cap is not reached."""
    c = S.command(str(rec.get("commandId") or ""))
    return bool(c) and c.get("status") == "failed" and int(rec.get("pushes") or 1) < MAX_PUSHES


_last: dict[str, Any] = {"ok": True, "watching": False, "message": "The approvals watcher has not run yet.", "at": ""}


def _note(r: dict[str, Any], at: str) -> dict[str, Any]:
    global _last
    _last = {**r, "at": at}
    return _last


def last() -> dict[str, Any]:
    """What the last pass did (status → `approvals`)."""
    return dict(_last)


# ---- the watcher thread (one per console server)

_thread: threading.Thread | None = None
_stop = threading.Event()


def _enabled() -> bool:
    try:
        import console_context as cx
        return bool(cx.plugin_enabled(S.FOLDER))
    except Exception:  # noqa: BLE001 — outside the console (tests) there is no plugin switch
        return True


def _run() -> None:
    while not _stop.wait(POLL_S):
        try:
            if _enabled():
                tick()
                P.sweep()  # pop-ups past their time fall back to their default, read or not
        except Exception:  # noqa: BLE001 — the watcher outlives any one bad pass
            time.sleep(POLL_S)


def start() -> bool:
    """Starts the watcher once. `AXF_PHONE_CONNECT_APPROVALS=off` keeps it off (self-tests drive `tick` themselves)."""
    global _thread
    if (os.environ.get("AXF_PHONE_CONNECT_APPROVALS") or "").strip().lower() == "off":
        return False
    if _thread is not None and _thread.is_alive():
        return True
    _stop.clear()
    _thread = threading.Thread(target=_run, name="phone-connect-approvals", daemon=True)
    _thread.start()
    return True


def stop() -> None:
    _stop.set()
