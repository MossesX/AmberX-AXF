"""Phone pop-ups (popup@1): one library for every pop-up that asks Brett something on his phone (Brett, Dec 18 2026).

A feature says what to show and which buttons, and gets his tap back:

    cap = plugin_services.get("axf.popup@1")
    p = cap.ask({"title": "Step over its time cap", "message": "s3 ran 40 min of 30.",
                 "buttons": [{"id": "kill", "label": "Kill it", "style": "danger"},
                             {"id": "keep", "label": "Keep going", "style": "primary"}],
                 "default": "keep", "timeoutSeconds": 300, "source": "time-cap"}, on_answer=fn)
    cap.wait(p["id"], 30)   # → the record; `answer` = {button, by, at, how: tap | timeout}

Or the same through REST `POST popups` / MCP `phone_connect_popup` (plugin-commands), or a preset (`preset: step-cap`).

How a pop-up reaches the phone:
- **approval / veto** (only the approvals watcher raises these, approvals.py): the `approval` command the phone has
  always shown (phone-connect@1 approval.show), same arguments, same look. Brett's tap on the phone is the decision;
  it goes through the approvals relay exactly as before (service.take_reply → relay_decision) and is recorded here.
- **custom**: a high-priority `notify` that opens the console's pop-up (`phone.popup:<id>` → web/Popup.tsx, a
  framework dialog, phone first). His tap there, with his own signed-in browser (personOnly), is the answer. A native
  `popup.show` wire command for the Phone Connect app is a deferred gap (Android is on hold): when it lands, `deliver`
  sends it instead and the answer path stays the same.

No answer by `expiresAt` = the `default` button, answered by `timeout` (none = `expired`). Every raise, delivery,
answer and timeout is a line in the log (who, when, what). A session can raise a pop-up but never answer one, and no
route, tool or command answers an approval or veto pop-up: those are decided only by Brett's tap on the phone.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Callable
from urllib.parse import quote

from . import engine as E
from . import service as svc
from . import store as S

TAG = "popup@1"
KINDS = ("custom", "approval", "veto")
STYLES = ("primary", "neutral", "danger", "success", "ghost", "quiet")  # the framework Button tones
STATES = ("open", "answered", "expired", "cancelled")
LIMITS = {"title": E.LIMITS["title"], "message": E.LIMITS["body"], "details": E.LIMITS["summary"], "label": 40,
          "buttons": 6, "source": 120, "ref": 160, "timeoutMin": 1, "timeoutMax": 86400, "timeoutDefault": 600}
NOTIFY_ID = "phone-connect.popup"
APPROVALS_BY = "approvals"  # the only raiser allowed to make approval / veto pop-ups
RE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")

# Ready-made pop-ups for this plan's notices; the caller fills `message` (and may override anything).
PRESETS: dict[str, dict[str, Any]] = {
    "step-cap": {"title": "Step over its time cap", "buttons": [{"id": "kill", "label": "Kill it", "style": "danger"},
                                                                {"id": "keep-going", "label": "Keep going", "style": "primary"}],
                 "default": "keep-going", "timeoutSeconds": 300},
    "loop-stopped": {"title": "Loop stopped", "buttons": [{"id": "ok", "label": "OK", "style": "primary"}],
                     "default": "ok", "timeoutSeconds": 3600},
    "confirm": {"title": "Are you sure?", "buttons": [{"id": "yes", "label": "Yes", "style": "primary"}, {"id": "no", "label": "No", "style": "neutral"}],
                "default": "no", "timeoutSeconds": 600},
}
# the approval prompt's actions as buttons (labels and tones the phone's approval prompt has always shown)
APPROVAL_BUTTONS = {"approve": {"label": "Approve", "style": "success"}, "deny": {"label": "Deny", "style": "danger"},
                    "shelve": {"label": "Shelve", "style": "neutral"}}


class PopupError(svc.PhoneError):
    pass


def _fail(code: str, message: str) -> None:
    raise PopupError(E.wire_error(code, message))


# ---- the spec

def errors(spec: Any) -> list[str]:
    """What is wrong with a pop-up spec, in plain words (empty = fine)."""
    if not isinstance(spec, dict):
        return ["a pop-up is an object"]
    out: list[str] = []
    for k in spec:
        if k not in ("kind", "title", "message", "details", "buttons", "default", "timeoutSeconds", "source", "ref", "approval", "preset", "url"):
            out.append(f"a pop-up does not take {k}")
    if spec.get("kind", "custom") not in KINDS:
        out.append(f"kind is one of {', '.join(KINDS)}")
    t = spec.get("title")
    if not isinstance(t, str) or not t.strip() or len(t) > LIMITS["title"]:
        out.append(f"title is text up to {LIMITS['title']} characters")
    for k in ("message", "details", "source", "ref"):
        v = spec.get(k)
        if v is not None and (not isinstance(v, str) or len(v) > LIMITS[k]):
            out.append(f"{k} is text up to {LIMITS[k]} characters")
    bs = spec.get("buttons")
    if not isinstance(bs, list) or not 1 <= len(bs) <= LIMITS["buttons"]:
        out.append(f"buttons is a list of 1–{LIMITS['buttons']}")
        bs = []
    ids: list[str] = []
    for i, b in enumerate(bs):
        if not isinstance(b, dict) or not RE_ID.match(str(b.get("id") or "")):
            out.append(f"buttons[{i}].id is a short lower-case id (a-z, 0-9, -)")
            continue
        if b["id"] in ids:
            out.append(f"buttons[{i}].id {b['id']} is used twice")
        ids.append(b["id"])
        lab = b.get("label")
        if not isinstance(lab, str) or not lab.strip() or len(lab) > LIMITS["label"]:
            out.append(f"buttons[{i}].label is text up to {LIMITS['label']} characters")
        if b.get("style", "neutral") not in STYLES:
            out.append(f"buttons[{i}].style is one of {', '.join(STYLES)}")
        extra = [k for k in b if k not in ("id", "label", "style")]
        if extra:
            out.append(f"buttons[{i}] does not take {', '.join(extra)}")
    d = spec.get("default")
    if d not in (None, "") and d not in ids:
        out.append("default is one of the buttons' ids (or empty: no answer = expired)")
    to = spec.get("timeoutSeconds")
    if to is not None and (not isinstance(to, int) or isinstance(to, bool) or not LIMITS["timeoutMin"] <= to <= LIMITS["timeoutMax"]):
        out.append(f"timeoutSeconds is a whole number {LIMITS['timeoutMin']}–{LIMITS['timeoutMax']}")
    if spec.get("kind") in ("approval", "veto") and not isinstance(spec.get("approval"), dict):
        out.append("an approval pop-up carries the approval it shows")
    return out


def with_preset(spec: dict[str, Any]) -> dict[str, Any]:
    name = spec.get("preset")
    if not name:
        return spec
    if name not in PRESETS:
        _fail("validation", f"preset is one of {', '.join(PRESETS)}")
    return {**PRESETS[name], **{k: v for k, v in spec.items() if k != "preset"}, "preset": name}


def normal(spec: dict[str, Any]) -> dict[str, Any]:
    """Fill the defaults: kind custom, every button a style, the timeout."""
    out = {k: v for k, v in spec.items() if v is not None}
    out["kind"] = out.get("kind") or "custom"
    out["buttons"] = [{"id": b["id"], "label": b["label"].strip(), "style": b.get("style") or "neutral"} for b in spec["buttons"]]
    out["default"] = spec.get("default") or ""
    out["timeoutSeconds"] = spec.get("timeoutSeconds") or LIMITS["timeoutDefault"]
    out["title"] = spec["title"].strip()
    return out


# ---- approvals as pop-ups (approvals.py raises them; the phone gets the approval.show it always got)

PLAIN_ACTIONS = {"approve": "approve", "decline": "deny", "deny": "deny"}  # the hub's words → the prompt's actions
VETO_ACTIONS = {"deny": "deny", "approve-now": "approve", "shelve": "shelve"}


def from_feed(item: dict[str, Any], at: str = "") -> dict[str, Any]:
    """One approvals-relay@1 `pending()` item → its pop-up spec (kind approval or veto, the prompt's actions as buttons)."""
    veto = item.get("kind") == "veto"
    words = VETO_ACTIONS if veto else PLAIN_ACTIONS
    actions = list(dict.fromkeys(words[a] for a in item.get("actions") or [] if a in words)) or (["deny"] if veto else ["approve", "deny"])
    ap: dict[str, Any] = {"approvalId": item["id"]}
    for k, cap in (("tool", "tool"), ("title", "title"), ("summary", "summary")):
        v = str(item.get(k) or "").strip()[: E.LIMITS[cap]]
        if v:
            ap[k] = v
    left = item.get("secondsLeft")
    if veto and isinstance(left, int) and not isinstance(left, bool) and 0 < left <= 86400:
        ap["secondsLeft"] = left
    rev = item.get("rev")
    if isinstance(rev, int) and not isinstance(rev, bool) and 0 <= rev <= E.LIMITS["revMax"]:
        ap["rev"] = rev
    title = ap.get("title") or ap.get("tool") or ("Held call" if veto else "Approval waiting")
    spec: dict[str, Any] = {"kind": "veto" if veto else "approval", "title": title[: LIMITS["title"]], "approval": ap, "source": "approvals",
                            "buttons": [{"id": a, **APPROVAL_BUTTONS[a]} for a in actions],
                            # no tap on a veto = the countdown runs it; no tap on an approval = it stays waiting on axHub
                            "default": "", "timeoutSeconds": _ttl(item, at or svc.now())}
    if ap.get("summary"):
        spec["message"] = ap["summary"]
    return spec


def _ttl(item: dict[str, Any], at: str) -> int:
    """How long the prompt may be answered: a running countdown's seconds, else until the approval expires (≤ 1 h)."""
    top = E.LIMITS["ttlMax"]
    left = item.get("secondsLeft")
    if item.get("kind") == "veto" and not item.get("shelved") and isinstance(left, int) and left > 0:
        return max(1, min(left, top))
    exp = item.get("expiresAt")
    if E.is_timestamp(exp):
        return max(1, min(int((E.ms(exp) - E.ms(at)) / 1000), top))
    return top


def approval_arguments(spec: dict[str, Any]) -> dict[str, Any]:
    """An approval / veto pop-up → the `approval` command's arguments (exactly what the phone has always been sent)."""
    ap = spec["approval"]
    args: dict[str, Any] = {"approvalId": ap["approvalId"], "kind": spec["kind"], "actions": [b["id"] for b in spec["buttons"]]}
    for k in ("tool", "title", "summary", "secondsLeft", "rev"):
        if k in ap:
            args[k] = ap[k]
    return args


# ---- raise, deliver, answer, time out

def raise_popup(spec: Any, by: dict[str, Any], device_id: str = "", at: str = "") -> dict[str, Any]:
    """Make a pop-up and send it to the phone. Raises PopupError on a bad spec; a phone that can't be reached is no
    error: the pop-up still waits in the console (Brett can answer it there) and falls back to its default in time."""
    at = at or svc.now()
    if not isinstance(spec, dict):
        _fail("validation", "a pop-up is an object")
    spec = with_preset(spec)
    errs = errors(spec)
    if errs:
        _fail("validation", "; ".join(errs))
    spec = normal(spec)
    by = by if isinstance(by, dict) and by.get("kind") in E.FROM_KINDS else {"kind": "session", "who": "unknown", "via": "console"}
    if spec["kind"] != "custom" and not (by.get("kind") == "service" and by.get("who") == APPROVALS_BY):
        _fail("denied", "approval and veto pop-ups come only from the approvals watcher; raise a custom pop-up")
    if spec["kind"] == "custom" and not S.feature("popup"):
        _fail("denied", f"{S.FEATURES['popup']['label']} is switched off in Settings → Plugins → Phone Connect")
    pid = svc.new_id()
    rec: dict[str, Any] = {"$axf": TAG, "id": pid, "at": at, "from": by, **spec, "state": "open",
                           "expiresAt": E.iso(E.ms(at) + spec["timeoutSeconds"] * 1000), "answer": None, "delivery": None, "updatedAt": at}
    rec["delivery"] = deliver(rec, device_id, at)
    S.save_popup(rec)
    S.log({"at": at, "op": "popup-raise", "id": pid, "kind": rec["kind"], "title": rec["title"], "buttons": [b["id"] for b in rec["buttons"]],
           "default": rec["default"], "from": by, "delivered": bool(rec["delivery"].get("ok"))})
    return view(rec)


def page(pid: str) -> str:
    """The console's own pop-up page for one pop-up (the console action phone.popup:<id>)."""
    return f"{svc.origin()}/?axf-open={quote(f'phone.popup:{pid}', safe=':')}"


def deliver(rec: dict[str, Any], device_id: str = "", at: str = "") -> dict[str, Any]:
    """Send it to the phone: approval.show for approvals and vetoes, a high-priority notification that opens the pop-up
    for the rest. Never raises: says what happened."""
    by = rec["from"]
    try:
        if rec["kind"] in ("approval", "veto"):
            r = svc.send("approval", approval_arguments(rec), by, device_id, correlation_id=f"popup:{rec['id']}",
                         ttl=min(rec["timeoutSeconds"], E.LIMITS["ttlMax"]), at=at)
        else:
            body = rec.get("message") or ""
            args = {"kind": "alert", "title": rec["title"][: E.LIMITS["title"]], "notifyId": NOTIFY_ID, "priority": "high", "url": page(rec["id"])}
            if body:
                args["body"] = body[: E.LIMITS["body"]]
            r = svc.send("notify", args, by, device_id, correlation_id=f"popup:{rec['id']}", ttl=min(rec["timeoutSeconds"], E.LIMITS["ttlMax"]), at=at)
    except svc.PhoneError as e:
        return {"ok": False, "code": e.err["code"], "message": e.err["message"], "how": "console"}
    return {"ok": True, "commandId": r["id"], "how": "approval" if rec["kind"] != "custom" else "notification"}


def settle(rec: dict[str, Any], at: str = "") -> dict[str, Any]:
    """An open pop-up past its time: answered with its default by `timeout`, or expired when it has none."""
    at = at or svc.now()
    if rec.get("state") != "open" or E.ms(at) < E.ms(rec["expiresAt"]):
        return rec
    if rec.get("default"):
        rec = {**rec, "state": "answered", "answer": {"button": rec["default"], "how": "timeout", "by": {"kind": "timeout"}, "at": at}, "updatedAt": at}
    else:
        rec = {**rec, "state": "expired", "answer": {"button": "", "how": "timeout", "by": {"kind": "timeout"}, "at": at}, "updatedAt": at}
    S.save_popup(rec)
    S.log({"at": at, "op": "popup-timeout", "id": rec["id"], "kind": rec["kind"], "button": rec["answer"]["button"]})
    _fire(rec)
    return rec


def answer(pid: str, button: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Brett's tap on a custom pop-up (personOnly: his own signed-in browser, never the console token)."""
    at = at or svc.now()
    if not isinstance(by, dict) or by.get("kind") != "person":
        _fail("denied", "a pop-up is answered only by Brett's own tap; a session can raise one, never answer it")
    with S.LOCK:
        rec = get(pid, at)
        if rec["kind"] != "custom":
            _fail("denied", "an approval or veto is decided only by your tap on the phone's approval prompt (or on axHub)")
        if rec["state"] != "open":
            _fail("expired", f"this pop-up is already {rec['state']}")
        if button not in [b["id"] for b in rec["buttons"]]:
            _fail("validation", f"button is one of {', '.join(b['id'] for b in rec['buttons'])}")
        rec = {**rec, "state": "answered", "answer": {"button": button, "how": "tap", "by": {"kind": "person", "who": str(by.get("who") or "")[:160], "via": by.get("via", "console")}, "at": at}, "updatedAt": at}
        S.save_popup(rec)
    S.log({"at": at, "op": "popup-answer", "id": pid, "kind": rec["kind"], "button": button, "by": rec["answer"]["by"]})
    _fire(rec)
    return view(rec)


def from_phone(c: dict[str, Any], r: dict[str, Any], relay: dict[str, Any] | None, at: str = "") -> None:
    """service.take_reply hands every finished phone result here; an approval pop-up's decision is recorded (it was
    already checked personOnly by the engine and passed to the relay)."""
    cid = str(c.get("correlationId") or "")
    if not cid.startswith("popup:"):
        return
    rec = S.popup(cid[6:])
    if not rec or rec.get("state") != "open":
        return
    at = at or svc.now()
    data = r.get("data") if isinstance(r.get("data"), dict) else {}
    if c["command"] == "approval" and r.get("ok") and "decision" in data:
        rec = {**rec, "state": "answered", "answer": {"button": data["decision"], "how": "tap", "by": {"kind": "person", "tap": (r.get("by") or {}).get("tap"), "via": "phone"},
                                                       "at": at, "relay": {"ok": bool((relay or {}).get("ok")), "code": (relay or {}).get("code", "")}}, "updatedAt": at}
        S.save_popup(rec)
        S.log({"at": at, "op": "popup-answer", "id": rec["id"], "kind": rec["kind"], "button": data["decision"], "by": {"kind": "person", "via": "phone"}})
        _fire(rec)
    elif not r.get("ok"):
        S.save_popup({**rec, "delivery": {**(rec.get("delivery") or {}), "ok": False, "code": (r.get("error") or {}).get("code", ""), "message": (r.get("error") or {}).get("message", "")}, "updatedAt": at})


def cancel(pid: str, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """The raiser takes its question back (the step finished anyway): no answer is recorded."""
    at = at or svc.now()
    with S.LOCK:
        rec = get(pid, at)
        if rec["state"] != "open":
            return view(rec)
        rec = {**rec, "state": "cancelled", "updatedAt": at}
        S.save_popup(rec)
    S.log({"at": at, "op": "popup-cancel", "id": pid, "from": by})
    _fire(rec)
    return view(rec)


def get(pid: str, at: str = "") -> dict[str, Any]:
    rec = S.popup(pid)
    if not rec:
        _fail("not_found", f"no pop-up {pid}")
    return settle(rec, at)


def wait(pid: str, seconds: float = 0) -> dict[str, Any]:
    """The pop-up once it is answered, expired or cancelled, or as it stands when the wait runs out (≤ 60 s)."""
    end = time.time() + max(0.0, min(float(seconds or 0), 60.0))
    rec = get(pid)
    while rec["state"] == "open" and time.time() < end:
        time.sleep(0.25)
        rec = get(pid)
    return view(rec)


def popups(state: str = "", limit: int = 50, at: str = "") -> list[dict[str, Any]]:
    return [view(settle(p, at)) for p in S.popups(limit) if not state or settle(p, at)["state"] == state]


def sweep(at: str = "") -> int:
    """Time out every open pop-up past its time (the watcher thread runs it), so callbacks fire with no one reading."""
    n = 0
    for p in S.popups(200):
        if p.get("state") == "open" and settle(p, at).get("state") != "open":
            n += 1
    return n


def view(rec: dict[str, Any]) -> dict[str, Any]:
    v = {k: rec[k] for k in rec if k != "approval"}
    if rec.get("kind") == "custom":
        v["page"] = page(rec["id"])
    return v


# ---- answers handed back in process (the raiser's callback)

_waiting: dict[str, Callable[[dict[str, Any]], None]] = {}
_wlock = threading.Lock()


def _fire(rec: dict[str, Any]) -> None:
    with _wlock:
        fn = _waiting.pop(rec["id"], None)
    if fn:
        try:
            fn(view(rec))
        except Exception:  # noqa: BLE001 — a raiser's callback never breaks the answer
            pass


class PopupCapability:
    """axf.popup@1: any plugin raises a pop-up on Brett's phone and gets his tap back, without naming this plugin.
    No method answers one: that is only Brett's tap."""

    version = "axf.popup@1"
    presets = tuple(PRESETS)

    def ask(self, spec: dict[str, Any], *, by: dict[str, Any] | None = None, on_answer: Callable[[dict[str, Any]], None] | None = None, device_id: str = "") -> dict[str, Any]:
        who = by or {"kind": "service", "who": str((spec or {}).get("source") or "plugin")[:160], "via": "console"}
        rec = raise_popup(spec, who, device_id)
        if on_answer:
            with _wlock:
                _waiting[rec["id"]] = on_answer
        return rec

    def get(self, pid: str) -> dict[str, Any]:
        return view(get(pid))

    def wait(self, pid: str, seconds: float = 30) -> dict[str, Any]:
        return wait(pid, seconds)

    def cancel(self, pid: str, *, by: dict[str, Any] | None = None) -> dict[str, Any]:
        return cancel(pid, by or {"kind": "service", "who": "plugin", "via": "console"})

    def list(self, state: str = "", limit: int = 50) -> list[dict[str, Any]]:
        return popups(state, limit)
