"""Delivery of every push (rule 47: one phone app delivers every push).

Every push to the phone (a notification, an approval prompt, a page to open) goes through Phone Connect only: there is
no second app to fall back to. So each one is recorded as delivered or failed, and one that could not be delivered is
never silent:

  * the command record carries `delivery`: pending (queued) → delivered (the phone acked or answered) | failed;
  * a failed push (refused before it was queued: no phone, offline, revoked; timed out; the phone answered it failed)
    goes into `undelivered.json` (store.py), one item per push with the message, since when and how often;
  * the systems check (health@1) shows item `phone-connect-delivery` in red with the message, since when, and a
    Retry button (its auto-fix, mode ask); the plugin's panel shows the same list with Retry per push and Retry all;
  * one console alert `phone-connect:undelivered:pushes` (notify type phone-connect.undelivered) is raised when the list
    stops being empty and resolved when it empties. A push of that type is never itself recorded, so a phone that
    cannot be reached does not feed a loop.

A later delivery of the same push (same command and arguments) clears its item; Retry sends it again and the item goes
once that send is delivered. An approval is not re-sent from here: Retry hands it back to the approvals watcher
(approvals.py), which pushes it again only while it still waits on axHub.
"""
from __future__ import annotations

import json
from typing import Any

from . import engine as E
from . import store as S

PUSHES = ("notify", "approval", "open_url")
# refused by a rule or a switch, not lost on the way: these are answers, not failed deliveries
NOT_DELIVERY = ("validation", "invalid", "denied", "confirmation_required", "consent_required")
NOTIFY_ID = "phone-connect.undelivered"
ALERT_KEY = "phone-connect:undelivered:pushes"
HEALTH_ID = "phone-connect-delivery"
KEEP = 50  # items kept; the oldest go first (since stays the first one still waiting)
BY = {"kind": "service", "who": "delivery-retry", "via": "console"}


def _svc() -> Any:
    from . import service  # late: service.py imports this module
    return service


def is_push(command: str, arguments: dict | None) -> bool:
    """A push whose delivery is tracked. The undelivered alert itself is not (no loop through a phone that is gone)."""
    if command not in PUSHES:
        return False
    return not (command == "notify" and (arguments or {}).get("notifyId") == NOTIFY_ID)


def key_of(command: str, arguments: dict | None) -> str:
    """One push, however often it was tried: its command and arguments."""
    return E.sha256hex(json.dumps([command, arguments or {}], sort_keys=True, ensure_ascii=False))[:16]


def title_of(command: str, arguments: dict | None) -> str:
    a = arguments or {}
    if command == "notify":
        return str(a.get("title") or "Notification")[:160]
    if command == "approval":
        what = a.get("summary") or a.get("tool") or a.get("approvalId") or ""
        return f"{'Veto countdown' if a.get('kind') == 'veto' else 'Approval prompt'}: {what}"[:160]
    return f"Open {a.get('url') or 'a page'}"[:160]


def _items() -> dict[str, dict[str, Any]]:
    return S.undelivered().get("items", {})


def _alert(on: bool, text: str = "") -> None:
    try:
        import console_context as cx
        if on:
            cx.raise_alert({"source": "phone-connect", "key": ALERT_KEY, "title": text[:160], "severity": "warning"})
        else:
            cx.resolve_alerts([ALERT_KEY])
    except Exception:  # noqa: BLE001 — an alert that can't be raised never stops the call
        pass


def record(command: str, arguments: dict | None, by: dict | None, error: dict, at: str, command_id: str = "") -> dict[str, Any] | None:
    """A push that did not reach the phone. Returns its item, or None when it is not a tracked failure. A refusal by a
    rule before it was queued (NOT_DELIVERY) is an answer, not a lost push; once queued (command_id), every failure
    counts, the phone's own refusals too (notifications blocked on the phone)."""
    if not is_push(command, arguments) or (not command_id and (error or {}).get("code") in NOT_DELIVERY):
        return None
    k = key_of(command, arguments)
    with S.LOCK:
        items = _items()
        was_empty = not items
        old = items.get(k) or {}
        it = {"id": k, "command": command, "title": title_of(command, arguments), "arguments": arguments or {},
              "by": by if isinstance(by, dict) else {}, "firstAt": old.get("firstAt") or at, "lastAt": at,
              "count": int(old.get("count") or 0) + 1, "code": str(error.get("code") or "unexpected"),
              "message": str(error.get("message") or "the phone did not take it")[:300], "commandId": command_id or old.get("commandId", "")}
        items[k] = it
        if len(items) > KEEP:
            for drop in sorted(items, key=lambda x: items[x]["lastAt"])[: len(items) - KEEP]:
                del items[drop]
        S.save_undelivered({"items": items})
    S.log({"at": at, "op": "undelivered", "command": command, "key": k, "code": it["code"], "commandId": command_id})
    if was_empty:
        _alert(True, f"A push did not reach the phone: {it['title']} ({it['message']})")
    return it


def delivered(command: str, arguments: dict | None, command_id: str, at: str) -> bool:
    """The phone took this push: its item (and any retry of it) is done. True when an item was cleared."""
    if not is_push(command, arguments):
        return False
    k = key_of(command, arguments)
    with S.LOCK:
        items = _items()
        gone = [x for x, it in items.items() if x == k or (command_id and it.get("retryId") == command_id)]
        if not gone:
            return False
        for x in gone:
            del items[x]
        S.save_undelivered({"items": items})
    S.log({"at": at, "op": "delivered", "command": command, "key": k, "commandId": command_id})
    if not items:
        _alert(False)
    return True


def view(at: str = "") -> dict[str, Any]:
    """What the panel, status and the systems check read: {count, since, latest, items (newest first)}."""
    at = at or E.now_iso()
    items = sorted(_items().values(), key=lambda it: it["lastAt"], reverse=True)
    since = min((it["firstAt"] for it in items), default="")
    out = [{k: it.get(k) for k in ("id", "command", "title", "firstAt", "lastAt", "count", "code", "message", "retryAt", "retryId")}
           | {"sinceAgo": E.ago(it["firstAt"], at) if E.is_timestamp(it["firstAt"]) else ""} for it in items]
    return {"count": len(out), "since": since, "sinceAgo": E.ago(since, at) if E.is_timestamp(since) else "", "latest": out[0] if out else None, "items": out}


def retry(item_id: str = "", by: dict | None = None, at: str = "") -> dict[str, Any]:
    """Send one undelivered push again (or every one when no id is given). Each answer says what happened to it; an
    item stays until its push is delivered."""
    svc = _svc()
    at = at or E.now_iso()
    items = _items()
    if item_id and item_id not in items:
        svc.fail("not_found", f"no undelivered push {item_id}")
    results: list[dict[str, Any]] = []
    for k in ([item_id] if item_id else list(items)):
        it = items[k]
        if it["command"] == "approval":
            results.append(_retry_approval(it, at))
            continue
        try:
            r = svc.send(it["command"], it["arguments"], it.get("by") or by or BY, at=at)
        except svc.PhoneError as e:
            # send() already counted it again with the new reason
            results.append({"id": k, "ok": False, "sent": False, "message": e.err.get("message", "")})
            continue
        with S.LOCK:
            cur = _items()
            if k in cur:
                cur[k] = {**cur[k], "retryId": r["id"], "retryAt": at}
                S.save_undelivered({"items": cur})
        results.append({"id": k, "ok": True, "sent": True, "commandId": r["id"], "message": "Sent again; it clears once the phone takes it."})
    S.log({"at": at, "op": "retry", "items": [r["id"] for r in results], "by": by or BY})
    sent = sum(1 for r in results if r["ok"])
    return {"ok": True, "retried": results, "sent": sent, "message": f"{sent} of {len(results)} sent again." if results else "Nothing is waiting.",
            "undelivered": view(at)}


def _retry_approval(it: dict[str, Any], at: str) -> dict[str, Any]:
    """An approval goes back to the approvals watcher: it pushes again only while the approval still waits."""
    aid = str(it["arguments"].get("approvalId") or "")
    with S.LOCK:
        st = S.approvals()
        st["pushed"].pop(aid, None)
        S.save_approvals({"pushed": st["pushed"]})
        cur = _items()
        cur.pop(it["id"], None)
        S.save_undelivered({"items": cur})
    if not cur:
        _alert(False)
    return {"id": it["id"], "ok": True, "sent": False, "message": "Handed back to the approvals watcher: it shows on the phone again if it still waits."}


# ---- systems check (health@1)

def health_probe(at: str = "") -> dict[str, Any]:
    v = view(at)
    if not v["count"]:
        return {"status": "ok", "summary": "Every push reached the phone (Phone Connect).", "details": []}
    last = v["latest"]
    n = v["count"]
    summary = (f"{n} push{'es' if n != 1 else ''} did not reach the phone since {v['since']} ({v['sinceAgo']}). "
               f"Latest: {last['title']}: {last['message']}")
    details = [f"{it['title']}: {it['message']} (since {it['firstAt']}, tried {it['count']}x)" for it in v["items"][:8]]
    return {"status": "error", "summary": summary[:400], "details": [*details, "Retry sends them again through Phone Connect; fix the phone first if it is offline or unpaired."],
            "since": v["since"], "link": "view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect/row:delivery/undelivered"}


def health_fix() -> dict[str, Any]:
    r = retry("", BY)
    if not r["retried"]:
        return {"state": "done", "message": "Nothing is waiting."}
    return {"state": "started" if r["sent"] else "failed", "message": r["message"], "waitS": 120}


def register(reg: Any) -> None:
    reg.register({"id": HEALTH_ID, "label": "Phone pushes delivered (Phone Connect)", "service": "phone", "order": 46, "severity": "error",
                  "interval": 5 * 60, "push": False,  # its own alert (phone-connect.undelivered) says it, once
                  "run": lambda: health_probe(),
                  "breaks": "A notification, approval prompt or page meant for your phone did not arrive, and nothing else carries it: Phone Connect is the only phone app.",
                  "instructions": ["Make sure the phone is paired and online (the Phone Connect check above).",
                                   "Then tap Retry here, or Settings → Plugins → Phone Connect → Retry."],
                  "autoFix": {"label": "Retry", "mode": "ask", "run": lambda: health_fix()}}, "phone-connect")
