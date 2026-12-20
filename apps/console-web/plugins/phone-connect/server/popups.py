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
  It also pops in the phone's overlay (Brett, Dec 20 2026): the console's pop-up page (web/Popup.tsx) with Approve and
  Deny, and for a veto its countdown with Deny (and Approve now / Shelve when the hub offers them). A tap there is
  decided by the hub through the console's approvals relay in his own signed-in browser (the same path as the
  console's banner; this module never decides), and the page then records the tap and the hub's answer here
  (`answer` with `relay`, personOnly). A tap the hub did not take leaves the pop-up open with why. An approval read
  through Brett's console browser (the console has no owner sign-in, `approval.feed` = browser) pops in the overlay
  only: the phone's native prompt would need that sign-in to reach the hub, the overlay's page does not.
- **custom**: the console's pop-up page (`phone.popup:<id>` → web/Popup.tsx, a framework dialog, phone first)
  opened in the phone's overlay (`open_url`, where overlay), the same overlay path every alert takes. The old way, a
  high-priority `notify` whose tap opens that page, is only the fallback for when the overlay command can't be
  queued (Open pages switched off, say). His tap there, with his own signed-in browser (personOnly), is the answer. A
  native `popup.show` wire command for the Phone Connect app is a deferred gap (Android is on hold): when it lands,
  `deliver` sends it instead and the answer path stays the same.
- **alert** (Brett, Dec 20 2026: every alert pops in the overlay, not only as a system notification): every `notify`
  the console sends to the phone (the alert hub's pushes and direct notifications, whatever their type) also gets a
  pop-up with its title, body and buttons, opened in the phone's overlay (`for_notify`, called by service.send). Its
  buttons are the notification type's own commands from the Notifications panel, Open for its link, and OK. It obeys
  the Notifications panel, asked again when the pop-up is made (`alert_gate`): a type pops when any channel that
  means "tell Brett" is on for it (`OVERLAY_CHANNELS`: Phone push, Console pop-up, Web push / ntfy), so console
  alerts and ntfy alerts take the same overlay path; every one off = no pop-up; low priority = the banner only;
  quiet hours hold all but urgent; the priority also says how long it stays up (`ALERT_STAY`). A type with Phone push
  off but another of those on pops in the overlay without a system notification (service.send `overlay_only`). Only
  this module makes them; no route or tool raises one.

Over any app (Brett, Dec 20 2026): the Phone Connect app shows every one of these overlay pop-ups (alert, approval,
veto, custom) as a floating web card over whatever is on the phone's screen ("display over other apps"), no console
page or app needing to be open on the phone. The command is the same `open_url` on `page(id)`; the app knows its own
console's pop-up page, loads the card for that id (`card(id)`: the console in page mode on the pop-up card view,
web/Popup.tsx → PopupCard) and answers `how: popup-card` (`CARD_HOW`) once the pop-up is really on the card. Approve /
Deny / a veto's Deny work from the card the same way as in the page: the hub decides, the card records it here. When
the web piece can't load there (the console is down, the wall wants a sign-in the app does not hold) the app falls
back by itself: the native approval prompt with Approve and Deny (approval.show, sent beside the overlay) and the
notification stay, and the page opens the old way (`how`: direct / notification). `delivery.overlay.how` says which.

While the console is open and active (a console window visible and focused, store.console_active; Brett, Dec 20
2026) nothing pops, neither in the phone's overlay nor in the console: the alert goes to the alerts list (bell) only
(`to_bell`, and `for_notify` before it makes an alert pop-up). An approval or veto is in the console's approvals
banner already; a custom pop-up is a bell alert whose link opens its page. With no console active it pops in the
phone's overlay as above.

No answer by `expiresAt` = the `default` button, answered by `timeout` (none = `expired`). Every raise, delivery,
answer and timeout is a line in the log (who, when, what). A session can raise a pop-up but never answer one, and no
route, tool or command answers an approval or veto pop-up: those are decided only by Brett's tap on the phone.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Callable
from urllib.parse import quote, urlsplit

import data_store

from . import engine as E
from . import service as svc
from . import store as S

TAG = "popup@1"
KINDS = ("custom", "approval", "veto", "alert")
STYLES = ("primary", "neutral", "danger", "success", "ghost", "quiet")  # the framework Button tones
STATES = ("open", "answered", "expired", "cancelled")
LIMITS = {"title": E.LIMITS["title"], "message": E.LIMITS["body"], "details": E.LIMITS["summary"], "label": 40,
          "buttons": 6, "source": 120, "ref": 160, "timeoutMin": 1, "timeoutMax": 86400, "timeoutDefault": 600}
NOTIFY_ID = "phone-connect.popup"
CARD_VIEW = "phone-connect-popup-card"  # the console view the phone's floating card shows (web/Popup.tsx POPUP_CARD_VIEW)
CARD_QUERY = "axf-popup"  # the address parameter that names the card's pop-up
CARD_HOW = "popup-card"  # the phone's `how` when the pop-up came up as its floating web card (PopupOverlay.kt)
EMBED_HOST = "phone-connect"  # embed@1: the host the Phone Connect app marks the console pages it shows with
APPROVALS_BY = "approvals"  # the only raiser allowed to make approval / veto pop-ups
ALERTS_BY = {"kind": "service", "who": "phone-connect", "via": "console"}  # who alert pop-ups are from (for_notify)
ANSWERED_HERE = ("custom", "alert")  # kinds Brett answers in the console's pop-up; the rest on the approval prompt
PHONE_CHANNEL = "amberx"  # the Notifications panel's Phone push channel
# every Notifications panel channel that pops a type in the phone's overlay: Phone push, the console's own pop-up and
# web push / ntfy all take the one overlay path (the old console-only pop-up and an ntfy-only alert never reached it)
OVERLAY_CHANNELS = (PHONE_CHANNEL, "popup", "webpush")
PRIORITIES = ("low", "normal", "high", "urgent")  # the Notifications panel's priorities
# how long an alert pop-up stays up by its panel priority (seconds); low never reaches the phone at all
ALERT_STAY = {"normal": 600, "high": 1800, "urgent": E.LIMITS["ttlMax"]}
ALERT_BUTTONS = 4  # the type's own commands shown on an alert pop-up (Open and OK come after them)
ALERT_KEEP_S = 86400  # a finished alert pop-up is kept a day, then dropped by the sweep
# the phone's own delivery troubles never pop: a pop-up that failed to open would raise the alert that pops again
NO_POPUP = ("phone-connect.command-failed", "phone-connect.offline", NOTIFY_ID)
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
        if k not in ("kind", "title", "message", "details", "buttons", "default", "timeoutSeconds", "source", "ref", "approval", "preset", "url", "alert"):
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
        extra = [k for k in b if k not in ("id", "label", "style") and not (k == "target" and spec.get("kind") == "alert")]
        if extra:
            out.append(f"buttons[{i}] does not take {', '.join(extra)}")
        tg = b.get("target")
        if tg is not None and (not isinstance(tg, str) or not tg or len(tg) > E.LIMITS["url"]):
            out.append(f"buttons[{i}].target is text up to {E.LIMITS['url']} characters")
    d = spec.get("default")
    if d not in (None, "") and d not in ids:
        out.append("default is one of the buttons' ids (or empty: no answer = expired)")
    to = spec.get("timeoutSeconds")
    if to is not None and (not isinstance(to, int) or isinstance(to, bool) or not LIMITS["timeoutMin"] <= to <= LIMITS["timeoutMax"]):
        out.append(f"timeoutSeconds is a whole number {LIMITS['timeoutMin']}–{LIMITS['timeoutMax']}")
    if spec.get("kind") in ("approval", "veto") and not isinstance(spec.get("approval"), dict):
        out.append("an approval pop-up carries the approval it shows")
    if spec.get("kind") == "alert" and not isinstance(spec.get("alert"), dict):
        out.append("an alert pop-up carries the notification it shows")
    if spec.get("kind") != "alert" and "alert" in spec:
        out.append("only an alert pop-up takes alert")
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
    out["buttons"] = [{"id": b["id"], "label": b["label"].strip(), "style": b.get("style") or "neutral", **({"target": b["target"]} if b.get("target") else {})}
                      for b in spec["buttons"]]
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
    if item.get("via") == "browser":
        ap["feed"] = "browser"  # read by his console browser: the overlay decides it, the native prompt could not
    title = ap.get("title") or ap.get("tool") or ("Held call" if veto else "Approval waiting")
    spec: dict[str, Any] = {"kind": "veto" if veto else "approval", "title": title[: LIMITS["title"]], "approval": ap, "source": "approvals",
                            "buttons": [{"id": a, **APPROVAL_BUTTONS[a]} for a in actions],
                            # no tap on a veto = the countdown runs it; no tap on an approval = it stays waiting (the console's Approvals screen lists it)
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

def raise_popup(spec: Any, by: dict[str, Any], device_id: str = "", at: str = "", hold: bool = False) -> dict[str, Any]:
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
    if spec["kind"] == "alert" and by is not ALERTS_BY:
        _fail("denied", "an alert pop-up is made from its notification: send the notification (phone.notify) and it pops by itself")
    if spec["kind"] in ("approval", "veto") and not (by.get("kind") == "service" and by.get("who") == APPROVALS_BY):
        _fail("denied", "approval and veto pop-ups come only from the approvals watcher; raise a custom pop-up")
    if spec["kind"] in ANSWERED_HERE and not S.feature("popup"):
        _fail("denied", f"{S.FEATURES['popup']['label']} is switched off in Settings → Plugins → Phone Connect")
    pid = svc.new_id()
    rec: dict[str, Any] = {"$axf": TAG, "id": pid, "at": at, "from": by, **spec, "state": "open",
                           "expiresAt": E.iso(E.ms(at) + spec["timeoutSeconds"] * 1000), "answer": None, "delivery": None, "updatedAt": at}
    rec["delivery"] = deliver(rec, device_id, at, hold)
    S.save_popup(rec)
    S.log({"at": at, "op": "popup-raise", "id": pid, "kind": rec["kind"], "title": rec["title"], "buttons": [b["id"] for b in rec["buttons"]],
           "default": rec["default"], "from": by, "delivered": bool(rec["delivery"].get("ok"))})
    return view(rec)


def page(pid: str) -> str:
    """The console's own pop-up page for one pop-up (the console action phone.popup:<id>)."""
    return f"{svc.origin()}/?axf-open={quote(f'phone.popup:{pid}', safe=':')}"


# ---- the hub's pages are the console's now: a link to one opens the same page in the console

# the hub's `#/<route>` addresses the console answers itself (the console's hub pages follow the same hash on load)
HUB_ROUTES = ("approvals", "handoff", "account", "users", "apps", "passes", "go-pass", "hub")
RE_HUB_HASH = re.compile(rf"^/(?:{'|'.join(HUB_ROUTES)})(?:[/?].*)?$")
RE_APPROVAL_ID = re.compile(r"^[0-9a-f-]{36}$")  # the id the console's request page takes
RE_RUN_ID = re.compile(r"^\d{8}-\d{6}-[a-z0-9]{4}$")  # a handoff run
APPROVALS_PATH = "/auth/admin/approvals"  # the hub's old approvals pages: the list, /log, /<id>
APPROVALS_VIEW = "view:axhub-approvals"  # control@1 addresses of the console's Approvals screen and its log
APPROVALS_LOG_VIEW = "view:axhub-approvals-log"
REVIEW_ACTION = "hub.review"  # the console action that opens one request's page (hub.review:<id>)


def _open(target: str) -> str:
    return f"{svc.origin()}/?axf-open={quote(target, safe=':')}"


def approvals_page(approval_id: Any = "") -> str:
    """The console's Approvals screen, or one request's page there when its id is given."""
    if isinstance(approval_id, str) and RE_APPROVAL_ID.match(approval_id):
        return _open(f"{REVIEW_ACTION}:{approval_id}")
    return _open(APPROVALS_VIEW)


def console_link(url: Any) -> Any:
    """A link to one of the hub's own pages (an approval's page or `approvalUrl`, the approvals list or log, the
    account page, the Apps page, a handoff, any `#/<route>` of the old hub web app) → the same page in the console, so nothing sent
    to the phone needs the hub's UI. The hub's files and feeds (`.json`, downloads, sign-in) and every other link are
    returned as given. Never raises."""
    if not isinstance(url, str) or not url.startswith("https://"):
        return url
    try:
        u = urlsplit(url)
        hub = urlsplit(svc.hub_base())
        if (u.hostname or "").lower() != (hub.hostname or "").lower() or u.port not in (None, 443) or u.username or u.password:
            return url
        path = re.sub(r"/+$", "", u.path)
        if path == "" and RE_HUB_HASH.match(u.fragment):
            return f"{svc.origin()}/#{u.fragment}"
        q = f"?{u.query}" if u.query else ""
        if path == APPROVALS_PATH:
            return f"{svc.origin()}/#/approvals{q}" if q else approvals_page()
        if path == f"{APPROVALS_PATH}/log":
            return f"{svc.origin()}/#/approvals/log{q}" if q else _open(APPROVALS_LOG_VIEW)
        if path.startswith(f"{APPROVALS_PATH}/") and RE_APPROVAL_ID.match(path[len(APPROVALS_PATH) + 1:]):
            aid = path[len(APPROVALS_PATH) + 1:]
            return f"{svc.origin()}/#/approvals/{aid}{q}" if q else approvals_page(aid)  # `?do=` keeps its pick
        if path == "/apps" and not q:
            return svc.app_url()  # the hub's old Apps page; its files (/apps/download/…, apps.json) stay as given
        if path == "/auth/account":
            return f"{svc.origin()}/#/account"
        if path == "/handoff" or (path.startswith("/handoff/") and RE_RUN_ID.match(path[9:])):
            return f"{svc.origin()}/#{path}{q}"
    except ValueError:
        pass
    return url


def card(pid: str) -> str:
    """The phone's floating card for one pop-up: the console in page mode, the pop-up card view alone, the id in the
    address. The Phone Connect app builds this same address from the id in `page(id)` (it never loads a link as given)."""
    return f"{svc.origin()}/?axf-embed={EMBED_HOST}&axf-embed-page=view:{CARD_VIEW}&{CARD_QUERY}={quote(pid, safe='')}"


def deliver(rec: dict[str, Any], device_id: str = "", at: str = "", hold: bool = False) -> dict[str, Any]:
    """Send it to the phone: approval.show for approvals and vetoes (with the overlay beside it); for a custom or alert
    pop-up the phone's overlay (an alert's notification is the one that made it). A custom pop-up whose overlay can't
    be queued falls back to the old path: a high-priority notification that opens its page. Never raises: says what
    happened."""
    by = rec["from"]
    at = at or svc.now()
    if S.console_active():
        return to_bell(rec)
    ttl = min(rec["timeoutSeconds"], E.LIMITS["ttlMax"])
    try:
        if rec["kind"] in ("approval", "veto") and (rec.get("approval") or {}).get("feed") == "browser":
            r = _pop(rec, device_id, at)
            return {"ok": True, "commandId": r["id"], "how": "overlay"}
        if rec["kind"] in ("approval", "veto"):
            r = svc.send("approval", approval_arguments(rec), by, device_id, correlation_id=f"popup:{rec['id']}", ttl=ttl, at=at)
            out: dict[str, Any] = {"ok": True, "commandId": r["id"], "how": "approval"}
            try:  # the prompt is on its way; the same approval in the overlay, with Approve / Deny in front of him
                out["overlay"] = {"ok": True, "commandId": _pop(rec, device_id, at)["id"]}
            except svc.PhoneError as e:
                out["overlay"] = {"ok": False, "code": e.err["code"], "message": e.err["message"]}
            return out
        if rec["kind"] == "alert":
            r = _pop(rec, device_id, at, hold)
            return {"ok": True, "commandId": r["id"], "how": "overlay", **({"held": True} if r.get("held") else {})}
    except svc.PhoneError as e:
        return {"ok": False, "code": e.err["code"], "message": e.err["message"], "how": "console"}
    try:  # custom: the overlay path, like every alert
        r = _pop(rec, device_id, at, hold)
        return {"ok": True, "commandId": r["id"], "how": "overlay", **({"held": True} if r.get("held") else {})}
    except svc.PhoneError as e:
        over = {"ok": False, "code": e.err["code"], "message": e.err["message"]}
    # the overlay could not be queued: the old path, a notification whose tap opens the same page
    body = rec.get("message") or ""
    args = {"kind": "alert", "title": rec["title"][: E.LIMITS["title"]], "notifyId": NOTIFY_ID, "priority": "high", "url": page(rec["id"])}
    if body:
        args["body"] = body[: E.LIMITS["body"]]
    try:
        r = svc.send("notify", args, by, device_id, correlation_id=f"popup:{rec['id']}", ttl=ttl, at=at)
    except svc.PhoneError as e:
        return {"ok": False, "code": e.err["code"], "message": e.err["message"], "how": "console", "overlay": over}
    return {"ok": True, "commandId": r["id"], "how": "notification", "overlay": over}


CONSOLE_OPEN = "the console is open: it is in the alerts list (bell) instead of popping"


def to_bell(rec: dict[str, Any]) -> dict[str, Any]:
    """The console is active (store.console_active): nothing pops, on the phone or in the console. A custom pop-up
    becomes a bell alert whose link opens its page in the console, where his tap is still the answer; an approval or
    veto is already in the console's approvals banner, so nothing more is raised for it. Never raises."""
    if rec["kind"] in ANSWERED_HERE:
        svc._alert("popup", rec["id"], rec["title"], "info", body=str(rec.get("message") or ""), link=page(rec["id"]))  # noqa: SLF001
    return {"ok": True, "commandId": "", "how": "bell", "consoleActive": True, "message": CONSOLE_OPEN}


def _pop(rec: dict[str, Any], device_id: str = "", at: str = "", hold: bool = False) -> dict[str, Any]:
    """Open the pop-up's page in the phone's overlay (queued just after the notification that goes with it)."""
    return svc.send("open_url", {"url": page(rec["id"]), "where": "overlay"}, rec["from"], device_id, correlation_id=f"popup:{rec['id']}",
                    at=E.iso(E.ms(at or svc.now()) + 1), hold=hold)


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


RELAY_STATES = ("approved", "approved-now", "declined", "denied", "shelved")  # what the hub may say a decision became


def _relay_said(relay: Any) -> dict[str, Any]:
    """What the pop-up page reports of the hub's answer to his tap, cut to what is kept: {ok, state?, code?, message?}."""
    relay = relay if isinstance(relay, dict) else {}
    out: dict[str, Any] = {"ok": relay.get("ok") is True}
    if relay.get("state") in RELAY_STATES:
        out["state"] = relay["state"]
    for k, cap in (("code", 40), ("message", 300)):
        if isinstance(relay.get(k), str) and relay[k]:
            out[k] = relay[k][:cap]
    return out


def answer(pid: str, button: Any, by: dict[str, Any], at: str = "", relay: Any = None) -> dict[str, Any]:
    """Brett's tap on a pop-up (personOnly: his own signed-in browser, never the console token).

    A custom or alert pop-up: the tap is the answer. An approval or veto pop-up: the hub decided it (his tap went
    through the console's approvals relay in that same browser) and `relay` is what the hub answered; this records it.
    A decision the hub did not take is logged and the pop-up stays open, so he can tap again or open it in the console's Approvals screen."""
    at = at or svc.now()
    if not isinstance(by, dict) or by.get("kind") != "person":
        _fail("denied", "a pop-up is answered only by Brett's own tap; a session can raise one, never answer it")
    with S.LOCK:
        rec = get(pid, at)
        decided = rec["kind"] not in ANSWERED_HERE
        if decided and not isinstance(relay, dict):
            _fail("denied", "an approval or veto is decided by axHub: tap Approve or Deny in its pop-up, on the phone's approval prompt, or in the console's Approvals screen")
        if rec["state"] != "open":
            _fail("expired", f"this pop-up is already {rec['state']}")
        if button not in [b["id"] for b in rec["buttons"]]:
            _fail("validation", f"button is one of {', '.join(b['id'] for b in rec['buttons'])}")
        who = {"kind": "person", "who": str(by.get("who") or "")[:160], "via": by.get("via", "console")}
        said = _relay_said(relay) if decided else None
        if said is not None and not said["ok"]:
            rec = {**rec, "lastTry": {"button": button, "at": at, "by": who, "relay": said}, "updatedAt": at}
            S.save_popup(rec)
            S.log({"at": at, "op": "popup-try", "id": pid, "kind": rec["kind"], "button": button, "by": who, "code": said.get("code", "")})
            return view(rec)
        rec = {**rec, "state": "answered", "answer": {"button": button, "how": "tap", "by": who, "at": at, **({"relay": said} if said else {})}, "updatedAt": at}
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
    elif c["command"] == "open_url":
        # the overlay's own answer: how the page came up (console-overlay, console-app, notification …) or why not.
        # An alert pop-up is only the overlay, so this is its delivery; a custom one still has its notification.
        err = r.get("error") or {}
        over = {"ok": bool(r.get("ok")), "commandId": c["id"], **({"how": str(data.get("how") or "")[:40]} if r.get("ok") else {"code": err.get("code", ""), "message": err.get("message", "")})}
        was = rec.get("delivery") or {}
        now_ = {**was, "overlay": over}
        if rec.get("kind") == "alert" or (rec.get("delivery") or {}).get("how") == "overlay":
            now_ = {**now_, "ok": over["ok"], **({} if over["ok"] else {"code": over["code"], "message": over["message"]})}
        S.save_popup({**rec, "delivery": now_, "updatedAt": at})
    elif not r.get("ok"):
        S.save_popup({**rec, "delivery": {**(rec.get("delivery") or {}), "ok": False, "code": (r.get("error") or {}).get("code", ""), "message": (r.get("error") or {}).get("message", "")}, "updatedAt": at})


def gone(pid: str, at: str = "") -> bool:
    """The approval left axHub's feed with its pop-up still open (decided on axHub or in the console, or the countdown
    ran it): the pop-up closes, saying so. True when it closed one."""
    at = at or svc.now()
    with S.LOCK:
        rec = S.popup(pid)
        if not rec or rec.get("state") != "open" or rec.get("kind") not in ("approval", "veto"):
            return False
        rec = {**rec, "state": "cancelled", "gone": True, "updatedAt": at}
        S.save_popup(rec)
    S.log({"at": at, "op": "popup-gone", "id": pid, "kind": rec["kind"]})
    _fire(rec)
    return True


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
    """Time out every open pop-up past its time (the watcher thread runs it), so callbacks fire with no one reading.
    Finished alert pop-ups are dropped after ALERT_KEEP_S: every notification makes one, so they are not kept for good."""
    n = 0
    t = E.ms(at or svc.now())
    for p in S.popups(100000):
        if p.get("state") == "open":
            if settle(p, at).get("state") != "open":
                n += 1
        elif p.get("kind") == "alert" and t - E.ms(p.get("updatedAt") or p["at"]) > ALERT_KEEP_S * 1000:
            with S.LOCK:
                data_store.remove(S._pd().path(f"popups/{p['id']}.json"))  # noqa: SLF001 — the pop-ups' own folder
    return n


def view(rec: dict[str, Any]) -> dict[str, Any]:
    v = {k: rec[k] for k in rec if k != "approval"}
    v["page"] = page(rec["id"])
    v["card"] = card(rec["id"])
    # how it came up on the phone, once the phone said: its floating web card, or one of the fallbacks
    how = ((rec.get("delivery") or {}).get("overlay") or {}).get("how")
    if how:
        v["shownAs"] = "card" if how == CARD_HOW else "fallback"
    if isinstance(rec.get("approval"), dict):
        # what its pop-up needs to send the tap to the hub: which approval, its revision, and where its own page is:
        # the request in the console's Approvals screen (`hubPage` is the name the pop-up page reads; never the hub's UI)
        ap = rec["approval"]
        v["approval"] = {**{k: ap[k] for k in ("approvalId", "tool", "rev") if k in ap}, "hubPage": approvals_page(ap.get("approvalId"))}
    return v


# ---- every notification is a pop-up too (kind alert), under the Notifications panel

def alert_gate(notify_id: str, title: str = "", link: str = "") -> dict[str, Any]:
    """What the Notifications panel says about popping this notification type on the phone right now:
    {show, why, priority, actions}. Its channels (any of OVERLAY_CHANNELS on: Phone push, Console pop-up, Web push /
    ntfy), its priority (low = the banner only) and quiet hours (all but urgent held) decide; `actions` are the type's
    own command buttons. With no Notifications panel
    installed (or one that can't answer) it shows, as a normal-priority pop-up: the notification itself was let through."""
    out: dict[str, Any] = {"show": True, "why": "", "priority": "normal", "actions": []}
    if notify_id in NO_POPUP:
        return {**out, "show": False, "why": "about the phone's own link or pop-ups: it stays a notification"}
    gate = svc._notify_gate()  # noqa: SLF001 — the one place this plugin looks the panel up
    if gate is None:
        return out
    try:
        seen = gate.view([{"source": S.FOLDER, "key": "", "title": title, "link": link, "meta": {"notifyType": notify_id}}])
        v = seen[0]["notify"] if seen else {}
    except Exception:  # noqa: BLE001 — a panel that can't answer never stops an alert the hub already let through
        return out
    pri = v.get("priority") if v.get("priority") in PRIORITIES else "normal"
    out = {**out, "priority": pri, "actions": [a for a in v.get("actions") or [] if isinstance(a, dict)]}
    chans = v.get("channels") or {}
    if chans.get(PHONE_CHANNEL):
        return out
    # the panel already weighed quiet hours and priority into Phone push; the other channels it may leave on, so the
    # same two rules are kept here before they pop the overlay
    if not v.get("held") and pri != "low" and any(chans.get(ch) for ch in OVERLAY_CHANNELS):
        return out
    why = ("held for quiet hours (only urgent types pop then)" if v.get("held") else "low priority: the banner only" if pri == "low"
           else "Phone push is off for this type (and Console pop-up and Web push / ntfy with it) in Settings → Plugins → Notifications")
    return {**out, "show": False, "why": why}


def _button_id(label: str, taken: list[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:32] or "do"
    bid, n = base, 2
    while bid in taken:
        bid, n = f"{base}-{n}", n + 1
    return bid


def alert_spec(args: dict[str, Any], gate: dict[str, Any], held: bool = False) -> dict[str, Any]:
    """One notification's arguments → its pop-up: the same title and body, and its buttons: the type's commands from
    the Notifications panel, Open (its link) when it has one, then OK. No answer = it closes by itself."""
    pri = gate["priority"] if gate.get("priority") in ALERT_STAY else "high" if args.get("priority") == "high" else "normal"
    link = console_link(str(args.get("url") or ""))  # an approval link opens the console's Approvals screen
    buttons: list[dict[str, Any]] = []
    for a in gate.get("actions") or []:
        label, target = str(a.get("label") or "").strip()[: LIMITS["label"]], console_link(str(a.get("target") or ""))[: E.LIMITS["url"]]
        if not label or not target or len(buttons) >= ALERT_BUTTONS:
            continue
        buttons.append({"id": _button_id(label, [b["id"] for b in buttons] + ["open", "ok"]), "label": label,
                        "style": "success" if a.get("kind") == "approve" else "neutral", "target": target})
    if link and not any(b["target"] == link for b in buttons):
        buttons.append({"id": "open", "label": "Open", "style": "primary", "target": link})
    buttons.append({"id": "ok", "label": "OK", "style": "neutral" if len(buttons) else "primary"})
    spec: dict[str, Any] = {"kind": "alert", "title": str(args.get("title") or "Console alert")[: LIMITS["title"]], "buttons": buttons, "default": "",
                            # one held for a phone that is away stays as long as its notification is kept for it
                            "timeoutSeconds": max(ALERT_STAY[pri], svc.HOLD_TTL_S) if held else ALERT_STAY[pri], "source": "alerts",
                            "alert": {"notifyId": str(args.get("notifyId") or "")[: E.LIMITS["tool"]], "kind": str(args.get("kind") or "fyi"), "priority": pri}}
    if args.get("body"):
        spec["message"] = str(args["body"])[: LIMITS["message"]]
    return spec


def for_notify(c: dict[str, Any], hold: bool = False, at: str = "") -> dict[str, Any]:
    """service.send hands every `notify` it queued here: the same notification as a pop-up in the phone's overlay
    (title, body, its buttons). {shown, why, popup?}; never raises, and never touches the notification itself."""
    at = at or svc.now()
    try:
        args = c.get("arguments") if isinstance(c.get("arguments"), dict) else {}
        nid = str(args.get("notifyId") or "")
        if str(c.get("correlationId") or "").startswith("popup:"):
            return {"shown": False, "why": "it is a pop-up's own notification"}
        if S.console_active():
            # the alert hub's own pushes are already in the bell; a direct notification is put there
            if (c.get("from") or {}).get("who") != "alerts":
                svc._alert("notify", str(c.get("id") or nid), str(args.get("title") or "Phone notification"), "info",  # noqa: SLF001
                           body=str(args.get("body") or ""), link=str(args.get("url") or ""))
            S.log({"at": at, "op": "popup-skip", "notifyId": nid, "command": c.get("id", ""), "why": CONSOLE_OPEN})
            return {"shown": False, "why": CONSOLE_OPEN, "bell": True}
        if not S.feature("popup"):
            why = f"{S.FEATURES['popup']['label']} is switched off in Settings → Plugins → Phone Connect"
        else:
            gate = alert_gate(nid, str(args.get("title") or ""), str(args.get("url") or ""))
            why = "" if gate["show"] else gate["why"]
        if why:
            S.log({"at": at, "op": "popup-skip", "notifyId": nid, "command": c.get("id", ""), "why": why})
            return {"shown": False, "why": why}
        rec = raise_popup(alert_spec(args, gate, bool(c.get("held"))), ALERTS_BY, str(c.get("deviceId") or ""), at, hold=hold)
        return {"shown": bool(rec["delivery"].get("ok")), "why": "" if rec["delivery"].get("ok") else str(rec["delivery"].get("message") or ""), "popup": rec}
    except Exception as e:  # noqa: BLE001 — the pop-up is extra: the notification already went
        S.log({"at": at, "op": "popup-skip", "command": c.get("id", ""), "why": f"could not make the pop-up: {e}"[:300]})
        return {"shown": False, "why": str(e)[:300]}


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
