"""Follow Amber (server part): one switch for the owner's consoles, and what Amber shows on it.

Brett, Nov 3 2026: with Follow Amber on, whatever Amber (a Claude session through the console's MCP or axHub) talks
about opens on his screen right away, and axHub's held / confirm calls pop up in the console as approval dialogs.

  GET  state                                      {on, by, at, clients, approvalDialog}: is it on (Amber reads this
                                                  before showing). approvalDialog {open, approvalId, pendingCount} is
                                                  read-only: the approval pop-up counts as open only while a console
                                                  shows it with a live pending approval behind it.
  POST state {on, by?}                            switch it (the owner's signed-in console, the CLI or the API)
  POST show  {target, kind?, focus?, highlight?, say?, to?, by?}
                                                  open what Amber names, focused and highlighted; a no-op when off.
                                                  target `build:<id>` (or a bare build id) opens the Build orchestrator
                                                  on that build; "<screen> <tab>" (e.g. "build-orchestrator pending") or
                                                  `focus` opens that tab or item on the screen. The answer's `status` is
                                                  delivered (a console acked it), pending or failed.
  POST approval {id?, by?}                        a held / confirm call is waiting: every follow client reads the
                                                  approvals feed now and pops it up (a no-op when off)
  GET  stream?client=<id>                         server-sent events, one follow-amber@1 frame per `data:`
  POST approval-dialog {client, open, approvalId, pendingCount, status}
                                                  a console reports its approval pop-up (it reads the hub's feed with
                                                  Brett's session; this server cannot). Reports expire by themselves.
  GET  recent                                     the last things shown

Showing only ever navigates. A show runs through the Console commands plugin (capability console-commands@1) with the
single grant `control.console.navigate`, so its runner refuses anything that would change data; screens, settings
tabs and dialogs open, navigation-only actions run, nothing else. When no console is open, Console commands' own
delivery applies (queue + wake through AmberX where that is installed).

With a paired phone (capability axf.phone@1, when a plugin provides it and its own switch is on), a show also brings
the console to the front on the phone at the same screen: `phone` in the answer says what the phone did. Like every
show it only navigates, and it is skipped for dialogs and actions.

Approvals are never decided here: the console's pop-up reads the hub's feed and a tap goes through the approvals
banner's relay with Brett's own browser session (lib-approvals / veto@1). This server holds no hub session.

Only the owner's consoles follow Amber (the console token or a hub admin); a hub user who isn't an admin gets 403.
State lives in .axf-console/plugins/follow-amber/state.json; the open streams live in memory.
Capability follow-amber@1: plugin_services.get("follow-amber@1").state() / .show(...) / .approval(...).
"""
from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse

import plugin_services

router = APIRouter()
FOLDER = "follow-amber"
FRAME = "follow-amber@1"
ROOT = Path(__file__).resolve().parents[5]
KINDS = ("screen", "settings", "dialog", "action")
TARGET_OF = {"screen": "console.screens", "settings": "console.settings", "dialog": "console.dialogs", "action": "console.actions"}
# The order a bare name is tried in: a screen first, then a settings tab, then a dialog.
TRY_ORDER = ("screen", "settings", "dialog")
NAVIGATE = ["control.console.navigate"]
TEXT_MAX = 300
CLIENT_MAX = 64

_lock = threading.Lock()
_clients: dict[str, dict[str, Any]] = {}
_recent: deque[dict[str, Any]] = deque(maxlen=30)
# What each console last said about its approval pop-up: client id → {open, approvalId, pendingCount, status, t}.
_dialogs: dict[str, dict[str, Any]] = {}
# A console repeats its report while the pop-up is open (every 10 s) and while it follows (every 30 s); a report older
# than this no longer counts, so a closed tab or a sleeping phone never leaves the pop-up listed as open.
DIALOG_OPEN_TTL = 45.0
DIALOG_REPORT_TTL = 90.0
DIALOG_STATUSES = ("open", "closed", "unknown")


def _data() -> Path:
    return Path(os.environ.get("AXF_FOLLOW_AMBER_DATA_DIR") or (ROOT / ".axf-console" / "plugins" / FOLDER))


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _text(v: Any, cap: int = TEXT_MAX) -> str:
    return v.strip()[:cap] if isinstance(v, str) else ""


# ---------------------------------------------------------------------- the switch

def load_state() -> dict[str, Any]:
    """{on, by, at}. Off unless someone switched it on (new options default off)."""
    try:
        s = json.loads((_data() / "state.json").read_text())
        return {"on": s.get("on") is True, "by": _text(s.get("by"), 80), "at": _text(s.get("at"), 40)}
    except (OSError, ValueError):
        return {"on": False, "by": "", "at": ""}


def save_state(on: bool, by: str) -> dict[str, Any]:
    s = {"on": bool(on), "by": _text(by, 80) or "console", "at": _now_iso()}
    d = _data()
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f"state.json.tmp-{os.getpid()}"
    tmp.write_text(json.dumps(s, indent=1) + "\n")
    tmp.replace(d / "state.json")
    broadcast({"type": "state", "on": s["on"], "by": s["by"], "at": s["at"]})
    return s


# ---------------------------------------------------------------------- follow clients (one stream per console tab)

def broadcast(frame: dict[str, Any]) -> int:
    """Send a follow-amber@1 frame to every open follow stream; → how many got it."""
    msg = {"$axf": FRAME, "at": _now_iso(), **frame}
    n = 0
    with _lock:
        for c in _clients.values():
            q, loop = c.get("queue"), c.get("loop")
            if q is not None and loop is not None:
                loop.call_soon_threadsafe(q.put_nowait, msg)
                n += 1
    return n


def client_count() -> int:
    with _lock:
        return sum(1 for c in _clients.values() if c.get("queue") is not None)


# ---------------------------------------------------------------------- the approval pop-up, as the consoles report it

def _valid_client(cid: str) -> bool:
    return 6 <= len(cid) <= CLIENT_MAX and all(ch.isalnum() or ch in "-_" for ch in cid)


def report_approval_dialog(client: str, open_: bool, approval_id: str = "", pending_count: int = 0, status: str = "") -> dict[str, Any]:
    """One console's pop-up state. Open needs a pending approval behind it: an open report with no approval id, no
    pending approval or an unknown read is stored as not open."""
    status = status if status in DIALOG_STATUSES else ("open" if open_ else "closed")
    pending = max(0, min(int(pending_count), 10_000))
    aid = _text(approval_id, 80)
    is_open = bool(open_) and status == "open" and bool(aid) and pending > 0
    if status == "open" and not is_open:
        status = "closed"
    rec = {"open": is_open, "approvalId": aid if is_open else None, "pendingCount": 0 if status == "unknown" else pending, "status": status, "t": time.time()}
    with _lock:
        _dialogs[client] = rec
        for cid in [c for c, r in _dialogs.items() if rec["t"] - r["t"] > DIALOG_REPORT_TTL]:
            del _dialogs[cid]
    return {k: v for k, v in rec.items() if k != "t"}


def approval_dialog(now: float | None = None) -> dict[str, Any]:
    """{open, approvalId, pendingCount, status}: open only while a console's fresh report shows the pop-up with a
    pending approval. With no fresh report that knows what is pending, the status is unknown (never open)."""
    now = time.time() if now is None else now
    with _lock:
        fresh = sorted((r for r in _dialogs.values() if now - r["t"] <= DIALOG_REPORT_TTL), key=lambda r: -r["t"])
    live = [r for r in fresh if r["open"] and now - r["t"] <= DIALOG_OPEN_TTL]
    if live:
        return {"open": True, "approvalId": live[0]["approvalId"], "pendingCount": live[0]["pendingCount"], "status": "open"}
    known = [r for r in fresh if r["status"] != "unknown"]
    if known:
        return {"open": False, "approvalId": None, "pendingCount": known[0]["pendingCount"], "status": "closed"}
    return {"open": False, "approvalId": None, "pendingCount": 0, "status": "unknown"}


# ---------------------------------------------------------------------- showing

def parse_target(target: str, kind: str = "") -> tuple[str, str]:
    """`kind:name` or a bare name → (kind or "", name). Known prefixes: screen, settings, dialog, action, approval, and
    build (`build:<id>` is a screen command: Console commands opens the Build orchestrator focused on that build)."""
    t = _text(target, 200)
    k = _text(kind, 20).lower()
    if k == "build" and t:
        return "screen", f"build:{t}"
    if not k and ":" in t:
        head, rest = t.split(":", 1)
        if head.lower() == "build" and rest.strip():
            return "screen", f"build:{rest.strip()}"
        if head.lower() in (*KINDS, "approval") and rest.strip():
            k, t = head.lower(), rest.strip()
    return k, t


def _console() -> Any | None:
    if not any(s["name"] == "console-commands@1" for s in plugin_services.available()):
        return None
    return plugin_services.get("console-commands@1")


def _open(kind: str, name: str, to: str, by: str, focus: str = "") -> dict[str, Any]:
    svc = _console()
    if svc is None:
        return {"ok": False, "code": "not_implemented", "message": "the Console commands plugin is off or missing (Settings → Plugins), so nothing can be opened"}
    action = "run" if kind == "action" else "open"
    cmd: dict[str, Any] = {"op": "act", "target": TARGET_OF[kind], "path": name, "action": action, "by": by, "reason": "Follow Amber: show what Amber is talking about"}
    inp = {k: v for k, v in {"to": to if to and to != "recent" else "", "focus": focus if kind == "screen" else ""}.items() if v}
    if inp:
        cmd["input"] = inp
    # navigate only: the runner refuses anything that would change data
    r = svc.run(cmd, NAVIGATE, by)
    if "status" in r:  # Console commands tried every live console, queued and woke one itself: its answer is the truth
        return r
    if r.get("ok") and not r.get("queued") and "delivered" in r and not _acked(r):
        # a connected console that never answered (a frozen phone tab): it opens on the next console, AmberX wakes one
        q = svc.queue_for_owner(cmd, NAVIGATE, by)
        r = {**r, "queued": True, "delivery": {"how": "queued", **q}, "message": "the open console didn't answer, so this waits for one to open; AmberX is asked to open it"}
    return r


def phone_address(kind: str, name: str, item: dict[str, Any] | None = None) -> str:
    """The console-control@1 address (or action deep link) a show lands on, for the phone's `?axf-open=`: a screen is
    `view:<id>`, a settings tab `view:settings/tab:settings.tabs=<tab>` (a plugin's sub-tab under its parent), a
    waiting approval `hub.review:<id>`. '' for what has no address (dialogs, actions)."""
    item = item if isinstance(item, dict) else {}
    iid = _text(item.get("id"), 120) or name
    if not iid or any(ch in iid for ch in " ?&#"):
        return ""
    if kind == "screen":
        return "" if iid.startswith("build:") else f"view:{iid}"
    if kind == "settings":
        parent, tab = _text(item.get("parent"), 60), iid
        if not parent and "/" in iid:  # "plugins/<plugin>"
            parent, tab = iid.split("/", 1)
        return f"view:settings/tab:settings.tabs={parent}/subtab:settings.subtabs={tab}" if parent else f"view:settings/tab:settings.tabs={tab}"
    if kind == "approval":
        return f"hub.review:{iid}"
    return ""


def to_phone(address: str, by: str = "amber") -> dict[str, Any] | None:
    """Bring the console to the front on the paired phone at `address` (axf.phone@1 `follow`). None when no plugin
    provides a phone or there is nothing to open; the phone's own switch and presence decide the rest. Never raises."""
    if not address:
        return None
    phone = plugin_services.get("axf.phone@1")
    if phone is None or not hasattr(phone, "follow"):
        return None
    try:
        r = phone.follow(address, by={"kind": "agent", "who": _text(by, 160) or "amber", "via": "console"})
    except Exception as e:  # noqa: BLE001 — the phone never stops a show
        return {"ok": False, "shown": False, "message": f"the phone could not be asked ({type(e).__name__})"}
    return {k: r[k] for k in ("ok", "shown", "message") if k in r}


def _acked(r: dict[str, Any]) -> bool:
    """A console really carried it out: its ack came back. `ok` alone only means the command was accepted or queued."""
    return any(x.get("ok") for x in r.get("delivered") or [] if isinstance(x, dict))


def _in_app(r: dict[str, Any]) -> bool:
    """A console running inside the phone's console app acked it (its ack carries `shell`): it is on the phone already."""
    return any(x.get("ok") and x.get("shell") for x in r.get("delivered") or [] if isinstance(x, dict))


def show(target: str, kind: str = "", highlight: str = "", say: str = "", to: str = "recent", by: str = "amber", focus: str = "") -> dict[str, Any]:
    """Open what Amber names in the owner's consoles (focused + highlighted), or nothing when Follow Amber is off."""
    st = load_state()
    k, name = parse_target(target, kind)
    if not name:
        return {"ok": False, "code": "invalid", "message": "target is needed: a screen, settings tab, dialog or action (name, title or words), or kind:name"}
    if k and k not in (*KINDS, "approval"):
        return {"ok": False, "code": "invalid", "message": f"kind must be one of {', '.join((*KINDS, 'approval'))}"}
    base = {"follow": st["on"], "target": name, **({"kind": k} if k else {})}
    if not st["on"]:
        return {"ok": True, "shown": False, **base, "message": "Follow Amber is off: nothing was opened (Brett turns it on in the console)"}
    highlight, say = _text(highlight, 200), _text(say)
    if k == "approval":
        n = broadcast({"type": "approval", "id": name, "say": say, "by": by})
        r: dict[str, Any] = {"ok": True, "shown": n > 0, **base, "consoles": n, "message": f"approval pop-up asked for in {n} console(s)" if n else "no console is following right now"}
    else:
        tried: list[str] = []
        r = {}
        raw: dict[str, Any] = {}
        for kk in ([k] if k else list(TRY_ORDER)):
            tried.append(kk)
            r = _open(kk, name, to, by, _text(focus, 200))
            # another kind is tried only when this one has no such name (no console open = the same for every kind)
            if r.get("ok") or r.get("code") != "not_found" or r.get("noConsole") or "no console is open" in str(r.get("message", "")):
                k = kk
                raw = r
                break
        if not r.get("ok"):
            r = {**{x: v for x, v in r.items() if x not in ("op", "path", "action")}, "shown": False, **base, "tried": tried, "status": "failed"}
        elif r.get("queued") or r.get("status") == "pending":
            # not on screen yet: never say "opened" for something only waiting for a console
            r = {"ok": True, "shown": False, "queued": bool(r.get("queued")), "status": "pending", **base, "kind": k, "delivery": r.get("delivery") or {},
                 "delivered": r.get("delivered") or [], "message": str(r.get("message") or "queued until a console opens")}
        else:
            item = r.get("item") or {}
            label = item.get("label") or name
            n = broadcast({"type": "show", "kind": k, "target": name, "label": label, "highlight": highlight, "say": say, "by": by})
            fx = str(r.get("focus") or "")
            r = {"ok": True, "shown": True, "status": "delivered", **base, "kind": k, "label": label, "consoles": n, "delivered": r.get("delivered") or [], **({"delivery": r["delivery"]} if r.get("delivery") else {}),
                 **({"focus": fx} if fx else {}),
                 "message": f"opened {label}" + (f" on {fx}" if fx else "") + (f" and highlighted {highlight}" if highlight else "")}
        if r.get("ok") and k in ("screen", "settings"):
            if _in_app(r):
                # the console inside the phone's app carried it out and brought itself to the front: asking the phone
                # to open the console there as well would load the page again (Brett, Nov 23 2026: "every time you
                # send me to any screen, it loads the home screen first")
                r["phone"] = {"ok": True, "shown": True, "message": "the console app on the phone opened it (no reload)"}
            else:
                # delivered elsewhere or still waiting for a console: the phone opens the console there
                ph = to_phone(phone_address(k, name, raw.get("item")), by)
                if ph is not None:
                    r["phone"] = ph
    with _lock:
        _recent.appendleft({"at": _now_iso(), "by": by, "kind": r.get("kind", k), "target": name, "ok": bool(r.get("ok")), "shown": bool(r.get("shown")), "message": _text(r.get("message"))})
    return r


def approval(aid: str = "", by: str = "amber", say: str = "") -> dict[str, Any]:
    """A held / confirm call is waiting for Brett: the follow clients read the feed now and pop it up."""
    st = load_state()
    gate = plugin_services.get("axf.notify@1")
    if gate is not None and not gate.allowed("follow.approval", "popup"):
        return {"ok": True, "shown": False, "follow": st["on"], "message": "the approval pop-up is off in the Notifications panel"}
    if not st["on"]:
        return {"ok": True, "shown": False, "follow": False, "message": "Follow Amber is off: the call waits in the approvals banner / axHub as usual"}
    n = broadcast({"type": "approval", "id": _text(aid, 80), "say": _text(say), "by": by})
    return {"ok": True, "shown": n > 0, "follow": True, "consoles": n, "message": f"{n} console(s) are reading the approvals feed now" if n else "no console is following right now; AmberX still notifies"}


# ---------------------------------------------------------------------- who is asking

def _owner(request: Request) -> str:
    """The caller's name when it is the owner (console token or a hub admin); anyone else → 403."""
    user = getattr(request.state, "axf_user", None)
    if user is None:
        return "console"
    if getattr(user, "admin", False):
        return str(getattr(user, "name", "") or "owner")
    raise HTTPException(403, "Follow Amber is for the owner's consoles only")


async def _body(request: Request) -> dict[str, Any]:
    try:
        b = await request.json()
        return b if isinstance(b, dict) else {}
    except Exception:  # noqa: BLE001 — an empty or non-JSON body = no fields
        return {}


# ---------------------------------------------------------------------- routes

@router.get("/state")
def get_state(request: Request) -> dict[str, Any]:
    _owner(request)
    return {"ok": True, **load_state(), "clients": client_count(), "approvalDialog": approval_dialog()}


@router.post("/state")
async def set_state(request: Request) -> dict[str, Any]:
    name = _owner(request)
    b = await _body(request)
    if not isinstance(b.get("on"), bool):
        raise HTTPException(400, "on must be true or false")
    return {"ok": True, **save_state(b["on"], _text(b.get("by"), 80) or name), "clients": client_count(), "approvalDialog": approval_dialog()}


@router.post("/approval-dialog")
async def post_approval_dialog(request: Request) -> dict[str, Any]:
    """A console's own report of its approval pop-up. It only describes the pop-up: nothing opens and nothing is decided."""
    _owner(request)
    b = await _body(request)
    cid = _text(b.get("client"), CLIENT_MAX + 1)
    if not _valid_client(cid):
        raise HTTPException(400, "client must be 6-64 letters, digits, - or _")
    n = b.get("pendingCount")
    rec = report_approval_dialog(cid, b.get("open") is True, _text(b.get("approvalId"), 80), n if isinstance(n, int) and not isinstance(n, bool) else 0, _text(b.get("status"), 20))
    return {"ok": True, "approvalDialog": approval_dialog(), "reported": rec}


@router.post("/show")
async def post_show(request: Request) -> dict[str, Any]:
    name = _owner(request)
    b = await _body(request)
    return await run_in_threadpool(show, _text(b.get("target"), 200), _text(b.get("kind"), 20), _text(b.get("highlight"), 200), _text(b.get("say")),
                                   _text(b.get("to"), 64) or "recent", _text(b.get("by"), 80) or name, _text(b.get("focus"), 200))


@router.post("/approval")
async def post_approval(request: Request) -> dict[str, Any]:
    name = _owner(request)
    b = await _body(request)
    return approval(_text(b.get("id"), 80), _text(b.get("by"), 80) or name, _text(b.get("say")))


@router.get("/recent")
def recent(request: Request) -> dict[str, Any]:
    _owner(request)
    with _lock:
        return {"ok": True, "items": list(_recent)}


@router.get("/stream")
async def stream(request: Request, client: str = "") -> StreamingResponse:
    _owner(request)
    cid = _text(client, CLIENT_MAX)
    if len(cid) < 6 or not all(ch.isalnum() or ch in "-_" for ch in cid):
        raise HTTPException(400, "client must be 6-64 letters, digits, - or _")
    q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    loop = asyncio.get_running_loop()
    with _lock:
        _clients[cid] = {"queue": q, "loop": loop, "since": time.time()}
    st = load_state()

    async def gen():
        try:
            yield "retry: 3000\n\n"
            yield f"data: {json.dumps({'$axf': FRAME, 'type': 'state', 'on': st['on'], 'by': st['by'], 'at': st['at']})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    m = await asyncio.wait_for(q.get(), timeout=20)
                    yield f"data: {json.dumps(m)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            with _lock:
                if _clients.get(cid, {}).get("queue") is q:
                    del _clients[cid]

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


class FollowAmber:
    """follow-amber@1 for the console's MCP tools (console_show, console_follow) and other plugins."""

    router = router

    def state(self) -> dict[str, Any]:
        return {**load_state(), "clients": client_count(), "approvalDialog": approval_dialog()}

    def approval_dialog(self) -> dict[str, Any]:
        """{open, approvalId, pendingCount, status}: the approval pop-up, open only while a pending approval backs it."""
        return approval_dialog()

    def show(self, target: str, kind: str = "", highlight: str = "", say: str = "", to: str = "recent", by: str = "amber", focus: str = "") -> dict[str, Any]:
        return show(target, kind, highlight, say, to, by, focus)

    def approval(self, aid: str = "", by: str = "amber", say: str = "") -> dict[str, Any]:
        return approval(aid, by, say)

    def phone(self, address: str, by: str = "amber") -> dict[str, Any] | None:
        """The phone half of a show for callers that open a console-control@1 address themselves (console_show with
        an address): a no-op when Follow Amber is off."""
        return to_phone(address, by) if load_state()["on"] else None


plugin_services.provide("follow-amber@1", FollowAmber(), folder=FOLDER)
