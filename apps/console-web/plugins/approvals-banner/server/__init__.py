"""Approvals banner (server part): the relay that lets Approve / Deny stay in the console.

Brett, Nov 6 2026: "How come when I click approve, it's going back to axHub, not staying on console?" The hub takes a
decision only with its own Origin and the session's CSRF value, and the browser can't send that from the console's
origin. So the tap comes here and this route posts it to the hub with the hub session cookie the same browser just
sent, and the answer goes back to the tap. The hub records it as Brett's (`web:<him>`), as if he tapped on its page.

  GET  relay                    {ok, relay}: can this browser decide through the relay right now?
  POST decide {id, action, rev?, via?, heard?}   action: approve | decline | deny | approve-now | shelve
                                                via: "voice" with `heard` (the words he said), rule 27
  POST seen {feed}               the hub's approvals feed reply this browser just read (approvals-relay@1 `pending`)

What keeps it Brett's own tap, never a session's:
  - only a browser the wall signed in as a hub admin: the console token (every Claude session, MCP, CLI, AmberX's server
    forwarding) is refused, and so is a request without the hub session cookie, which no session holds;
  - the request must come from the console's own origin as JSON (`wall.same_origin`), like every browser write;
  - only the `axhub_session` cookie is sent on, only to the wall's own hub over https, with redirects refused;
  - the cookie is never stored or logged. `relay.jsonl` in the plugin's data folder records who, what and the outcome;
  - nothing here decides by itself: the route exists for the tap, and is left out of the plugin's commands.

The owner sign-in (Brett, Nov 7 2026: Approve did nothing because the browser's hub cookie never reached the console):
when the tapping browser brings no hub session (or the hub no longer takes it), the console decides with its own
server-side owner sign-in to the hub, `AXF_HUB_RELAY_USER` + `AXF_HUB_RELAY_PASSWORD` (env only, never in the repo,
never logged, never sent anywhere but the wall's https hub). Same rules as above: only the wall's signed-in hub admin
browser may trigger it (optionally narrowed to `AXF_HUB_RELAY_OWNERS`, comma-separated usernames), from the console's
own pages, as JSON. The console token and every Claude session are still refused, so no session can approve its own
call. The hub records the decision as that account (`web:<relay user>`); `relay.jsonl` records who tapped, `via:
"owner"`, the action and the outcome. The session is kept in memory only and signed in again once when the hub drops it.

Brett's own voice (rule 27, Dec 7 2026: Approve and Deny by tap or by his own voice): a decision marked `via: "voice"`
with the words heard (`heard`) is taken only when it arrives through his own signed-in hub session: the browser's
`axhub_session` cookie, from the wall's signed-in hub admin browser on the console's own pages. It never falls back to
the owner sign-in (a voice decision with no hub session, or one the hub no longer takes, decides nothing), and the
console token, Claude sessions and agents stay refused exactly as for a tap. The actions stay `personOnly`. The result
says `via: "voice"`; `relay.jsonl` records the heard words (control characters stripped, capped) with who and what.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

import plugin_services
import wall

router = APIRouter()
FOLDER = "approvals-banner"
ROOT = Path(__file__).resolve().parents[5]
COOKIE = "axhub_session"
# The hub's own id rule (lib-hub isApprovalId).
ID_RE = re.compile(r"^[0-9a-f-]{36}$")
# Veto holds have a route per action; approve + decline go through the plain decide route (approve on a veto call is
# turned into approve-now by the hub itself, decision 105).
VETO_ROUTES = ("deny", "approve-now", "shelve")
PLAIN = ("approve", "decline")
TIMEOUT_S = 12.0
MESSAGE_MAX = 300
# Rule 27: how a decision was made. A tap is the default (no mark); voice carries the words heard.
VIA_VOICE = "voice"
HEARD_MAX = 200
NO_VOICE_SESSION = ("Nothing was decided: a decision by voice is taken only through your own signed-in axHub session, "
                    "and this browser's session didn't reach the console. Sign in to axHub in this browser, or tap it instead.")
HEALTH_CAP = "axf.health@1"
HEALTH_ID = "approvals-relay"
COOKIE_RE = re.compile(rf"(?:^|,\s*){COOKIE}=([^;,\s]+)")
NO_CREDENTIAL = ("Nothing was decided: this browser's axHub session didn't reach the console, and the console server has "
                 "no axHub owner sign-in (AXF_HUB_RELAY_USER / AXF_HUB_RELAY_PASSWORD). Settings → Plugins → Systems check "
                 "→ Approvals relay says how to set it.")


def _data() -> Path:
    return Path(os.environ.get("AXF_APPROVALS_BANNER_DATA_DIR") or (ROOT / ".axf-console" / "plugins" / FOLDER))


def hub_base() -> str:
    """The wall's hub (same value as /api/me), https only; '' when it can't be trusted."""
    hub = os.environ.get("AXF_WALL_HUB", "https://axhub.amberxai.com").strip().rstrip("/")
    u = urlsplit(hub)
    return hub if u.scheme == "https" and u.hostname and not u.path and not u.query else ""


def _log(entry: dict[str, Any]) -> None:
    """One line per decision relayed (never the cookie); a log that can't be written never stops a tap."""
    try:
        d = _data()
        d.mkdir(parents=True, exist_ok=True)
        with (d / "relay.jsonl").open("a") as f:
            f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **entry}) + "\n")
    except OSError:
        pass


def _admin_browser(request: Request) -> wall.Caller:
    """The wall's signed-in hub admin, or 403: the console token alone never decides."""
    c = wall.wall_caller(request.headers)
    if c is None or not c.admin:
        raise HTTPException(403, "Only your own signed-in browser can decide")
    return c


def _reply_json(r: httpx.Response) -> dict[str, Any]:
    try:
        j = r.json()
        return j if isinstance(j, dict) else {}
    except ValueError:
        return {}


def owner_credential() -> tuple[str, str] | None:
    """The console's server-side hub sign-in (env only), or None when it isn't set."""
    u = (os.environ.get("AXF_HUB_RELAY_USER") or "").strip()
    p = os.environ.get("AXF_HUB_RELAY_PASSWORD") or ""
    return (u, p) if u and p else None


def owner_may(c: wall.Caller) -> bool:
    """Only a wall admin, and only the names in AXF_HUB_RELAY_OWNERS when it is set."""
    if not c.admin:
        return False
    names = {n.strip().lower() for n in (os.environ.get("AXF_HUB_RELAY_OWNERS") or "").split(",") if n.strip()}
    return not names or c.name.lower() in names


class OwnerSession:
    """The owner's hub session cookie, in memory only; one sign-in at a time, signed in again when the hub drops it."""

    def __init__(self) -> None:
        self.cookie = ""
        self.lock = threading.Lock()

    def drop(self, cookie: str) -> None:
        with self.lock:
            if self.cookie == cookie:
                self.cookie = ""

    def get(self, hub: str, cred: tuple[str, str], client: httpx.Client) -> dict[str, Any]:
        """→ {ok, cookie} or {ok: False, code, message}."""
        with self.lock:
            if self.cookie:
                return {"ok": True, "cookie": self.cookie}
            r = sign_in(hub, cred, client)
            if r["ok"]:
                self.cookie = r["cookie"]
            return r


OWNER = OwnerSession()


def sign_in(hub: str, cred: tuple[str, str], client: httpx.Client) -> dict[str, Any]:
    """The hub's own sign-in form, posted from the server with the hub's Origin; → {ok, cookie} or why not."""
    r = client.post(f"{hub}/auth/login", headers={"Origin": hub, "Accept": "text/html"},
                    data={"username": cred[0], "password": cred[1], "rd": "/"})
    cookie = ""
    for v in r.headers.get_list("set-cookie"):
        m = COOKIE_RE.search(v)
        if m:
            cookie = m.group(1)
    where = r.headers.get("location") or ""
    if cookie and "/auth/first" in where:
        return {"ok": False, "code": "owner_password", "message": "Nothing was decided: the console's axHub sign-in must pick a new password first (sign in to axHub as that account once)."}
    if cookie and r.status_code in (302, 303):
        return {"ok": True, "cookie": cookie}
    if "err=busy" in where:
        return {"ok": False, "code": "owner_busy", "message": "Nothing was decided: axHub is slowing sign-ins down right now. Try again in a minute."}
    if "err=" in where:
        return {"ok": False, "code": "owner_refused", "message": "Nothing was decided: axHub refused the console's sign-in (AXF_HUB_RELAY_USER / AXF_HUB_RELAY_PASSWORD are wrong or the account is gone)."}
    return {"ok": False, "code": "owner_refused", "message": f"Nothing was decided: axHub didn't sign the console in (it answered {r.status_code})."}


def owner_decision(hub: str, cred: tuple[str, str], aid: str, action: str, rev: Any, client: httpx.Client, owner: OwnerSession = OWNER) -> dict[str, Any]:
    """One decision with the console's own owner session; a session the hub dropped is signed in again once."""
    for attempt in (1, 2):
        s = owner.get(hub, cred, client)
        if not s["ok"]:
            return s
        r = relay_decision(hub, s["cookie"], aid, action, rev, client)
        if r.get("code") != "no_session":
            return r
        owner.drop(s["cookie"])
    return {**r, "message": "Nothing was decided: axHub keeps refusing the console's sign-in session."}


def relay_decision(hub: str, cookie: str, aid: str, action: str, rev: Any, client: httpx.Client) -> dict[str, Any]:
    """Posts one decision to the hub with this browser's session; → {ok, state?, message, status, code?}."""
    head = {"Cookie": f"{COOKIE}={cookie}", "Accept": "application/json"}
    s = client.get(f"{hub}/auth/api/session", headers=head)
    csrf = _reply_json(s).get("csrf") if s.status_code == 200 else None
    if not isinstance(csrf, str) or not csrf:
        return {"ok": False, "code": "no_session", "status": s.status_code, "message": "axHub didn't take your session. Sign in to axHub again, then tap it again."}
    body: dict[str, Any] = {}
    if isinstance(rev, int) and not isinstance(rev, bool):
        body["rev"] = rev
    if action in PLAIN:
        url, body = f"{hub}/auth/api/approvals/{aid}", {**body, "action": action}
    else:
        url = f"{hub}/auth/api/approvals/{aid}/{action}"
    r = client.post(url, headers={**head, "Origin": hub, "Content-Type": "application/json", "X-AxHub-CSRF": csrf}, content=json.dumps(body))
    j = _reply_json(r)
    if r.status_code == 200 and j.get("ok") is not False:
        return {"ok": True, "status": 200, "state": j.get("state"), "message": str(j.get("message") or "")[:MESSAGE_MAX]}
    err = j.get("error") if isinstance(j.get("error"), dict) else {}
    return {"ok": False, "status": r.status_code, "code": str(err.get("code") or "hub_refused"), "state": j.get("state"),
            "message": str(err.get("message") or f"axHub answered {r.status_code}.")[:MESSAGE_MAX]}


def relay_state(c: wall.Caller | None, has_cookie: bool) -> dict[str, Any]:
    """Can this caller decide in place, through which sign-in, and if not, exactly why not."""
    if not hub_base():
        return {"relay": False, "via": "", "reason": "The console has no https hub address (AXF_WALL_HUB)."}
    if c is None or not c.admin:
        return {"relay": False, "via": "", "reason": "Only your own signed-in console browser (an axHub admin) can approve or deny here."}
    if has_cookie:
        return {"relay": True, "via": "browser", "reason": ""}
    if owner_credential() and owner_may(c):
        return {"relay": True, "via": "owner", "reason": ""}
    if owner_credential():
        return {"relay": False, "via": "", "reason": f"{c.name} isn't one of the console's approval owners (AXF_HUB_RELAY_OWNERS)."}
    return {"relay": False, "via": "", "reason": NO_CREDENTIAL}


@router.get("/relay")
def get_relay(request: Request) -> dict[str, Any]:
    """Decides in place only for a wall admin's browser (AmberX's token forwarding gets relay: false and keeps its own hosts)."""
    ensure_health()
    return {"ok": True, **relay_state(wall.wall_caller(request.headers), bool(request.cookies.get(COOKIE)))}


def voice_mark(b: dict[str, Any]) -> str | None:
    """→ the heard words for a `via: "voice"` decision, None for a tap; 400 for any other mark or no words."""
    via = b.get("via")
    if via is None or via == "tap":
        if "heard" in b:
            raise HTTPException(400, "heard goes only with via: voice")
        return None
    if via != VIA_VOICE:
        raise HTTPException(400, "via must be voice (or left out for a tap)")
    heard = b.get("heard")
    words = _CTRL_RE.sub(" ", heard).strip()[:HEARD_MAX] if isinstance(heard, str) else ""
    if not words:
        raise HTTPException(400, "A voice decision carries the words heard")
    return words


@router.post("/decide")
async def post_decide(request: Request) -> dict[str, Any]:
    c = _admin_browser(request)
    if not wall.same_origin(request):
        raise HTTPException(403, "Only from the console's own pages")
    if "application/json" not in (request.headers.get("content-type") or ""):
        raise HTTPException(415, "Send JSON")
    try:
        b = await request.json()
    except ValueError:
        raise HTTPException(400, "Send JSON") from None
    b = b if isinstance(b, dict) else {}
    aid, action, rev = b.get("id"), b.get("action"), b.get("rev")
    if not isinstance(aid, str) or not ID_RE.match(aid):
        raise HTTPException(400, "Not a request id")
    if action not in (*VETO_ROUTES, *PLAIN):
        raise HTTPException(400, "action must be approve, decline, deny, approve-now or shelve")
    heard = voice_mark(b)
    hub = hub_base()
    if not hub:
        raise HTTPException(503, "The console has no https hub address (AXF_WALL_HUB)")
    cookie = request.cookies.get(COOKIE) or ""
    if heard is not None:
        return await voice_decide(c, hub, cookie, aid, action, rev, heard)
    cred = owner_credential() if owner_may(c) else None
    if not cookie and not cred:
        r = {"ok": False, "code": "no_credential", "message": relay_state(c, False)["reason"]}
        _log({"by": c.name, "id": aid, "action": action, "ok": False, "via": "", "code": r["code"]})
        return r

    def send() -> dict[str, Any]:
        with httpx.Client(timeout=TIMEOUT_S, follow_redirects=False) as client:
            if cookie:
                r = relay_decision(hub, cookie, aid, action, rev, client)
                # The browser's own session first (the hub then names him); a session it no longer takes falls back.
                if r.get("code") != "no_session" or not cred:
                    return {**r, "via": "browser"}
            assert cred
            return {**owner_decision(hub, cred, aid, action, rev, client), "via": "owner"}

    try:
        r = await run_in_threadpool(send)
    except httpx.HTTPError as e:
        r = {"ok": False, "code": "unreachable", "via": "", "message": f"Couldn't reach axHub ({type(e).__name__}). Nothing was decided."}
    _log({"by": c.name, "id": aid, "action": action, "ok": r["ok"], "via": r.get("via", ""), "status": r.get("status"), "code": r.get("code", "")})
    return r


async def voice_decide(c: wall.Caller, hub: str, cookie: str, aid: str, action: str, rev: Any, heard: str) -> dict[str, Any]:
    """Rule 27: a voice decision only through his own hub session (the browser cookie), never the owner sign-in."""
    if not cookie:
        r: dict[str, Any] = {"ok": False, "code": "voice_needs_session", "via": VIA_VOICE, "message": NO_VOICE_SESSION}
    else:
        def send() -> dict[str, Any]:
            with httpx.Client(timeout=TIMEOUT_S, follow_redirects=False) as client:
                return relay_decision(hub, cookie, aid, action, rev, client)

        try:
            r = {**await run_in_threadpool(send), "via": VIA_VOICE}
        except httpx.HTTPError as e:
            r = {"ok": False, "code": "unreachable", "via": VIA_VOICE, "message": f"Couldn't reach axHub ({type(e).__name__}). Nothing was decided."}
        if r.get("code") == "no_session":
            r = {**r, "code": "voice_needs_session", "message": NO_VOICE_SESSION}
    _log({"by": c.name, "id": aid, "action": action, "ok": r["ok"], "via": VIA_VOICE, "heard": heard, "status": r.get("status"), "code": r.get("code", "")})
    return {**r, "heard": heard}


# ---- systems check: can the console decide in place?

def health_probe() -> dict[str, Any]:
    if not hub_base():
        return {"status": "error", "summary": "Approve / Deny can't work in the console: no https hub address (AXF_WALL_HUB).", "details": []}
    if owner_credential():
        return {"status": "ok", "summary": "Approve / Deny decide in the console (the console's own axHub owner sign-in is set).", "details": []}
    return {"status": "warn", "summary": "Approve / Deny in the console work only when your browser's axHub session reaches the console: the console has no owner sign-in.",
            "details": ["Set AXF_HUB_RELAY_USER and AXF_HUB_RELAY_PASSWORD (an axHub admin account) in the console's env, then redeploy."]}


_health_done = False


def ensure_health() -> bool:
    """Registers the relay item on the systems check once it provides axf.health@1 (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    reg = plugin_services.get(HEALTH_CAP)
    if reg is None:
        return False
    try:
        reg.register({"id": HEALTH_ID, "label": "Approvals relay (Approve / Deny in the console)", "service": "axhub", "order": 40, "severity": "warn",
                      "run": lambda: health_probe(),
                      "breaks": "Without it Approve and Deny in the console only work when the browser's axHub cookie reaches the console; otherwise they say so and you decide on axHub.",
                      "instructions": ["On the hub: `axhub users add console-relay --admin` (or use your own admin account) and note its password.",
                                       "In the console's Coolify env (or the installer's env file): AXF_HUB_RELAY_USER=<that user>, AXF_HUB_RELAY_PASSWORD=<its password>; optionally AXF_HUB_RELAY_OWNERS=<your hub username>.",
                                       "Redeploy the console; this item turns green."]}, FOLDER)
    except Exception:  # noqa: BLE001 — the relay works without its health item
        return False
    _health_done = True
    return True


# ---- approvals-relay@1: a decision Brett tapped on a paired phone (Phone Connect)
#
# The phone's tap reaches the console over its device token (phone-connect@1, personOnly: a result with by.kind
# "person" and a tap uuid, checked by the engine's decisionErrors before this is called). It is relayed with the
# console's owner sign-in, like a console tap without a browser cookie. No route, MCP tool, CLI command or voice phrase
# reaches this: it is a server-side capability, and it refuses anything that isn't a verified phone tap.

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
PHONE_ACTIONS = {"approval": {"approve": "approve", "deny": "decline"}, "veto": {"approve": "approve-now", "deny": "deny", "shelve": "shelve"}}


def phone_tap_errors(tap: Any) -> str:
    """'' when `tap` is a verified phone tap: {kind: "phone-tap", auth: "device", by: {kind: "person", tap: <uuid>}, deviceId, owner, approvalId, prompt, decision}."""
    if not isinstance(tap, dict) or tap.get("kind") != "phone-tap" or tap.get("auth") != "device":
        return "only a tap on the paired phone, over its device token, is relayed"
    by = tap.get("by") if isinstance(tap.get("by"), dict) else {}
    if by.get("kind") != "person" or not UUID_RE.match(str(by.get("tap") or "")):
        return "an approval is decided only by Brett's own tap"
    if not ID_RE.match(str(tap.get("approvalId") or "")):
        return "not a request id"
    if tap.get("decision") not in PHONE_ACTIONS.get(str(tap.get("prompt")), {}):
        return f"{tap.get('decision')!r} is not an action of a {tap.get('prompt')!r} prompt"
    return ""


# What waits on the hub, read with the same owner sign-in (read only). The console's banner reads this feed from
# Brett's browser; a paired phone has no browser open, so Phone Connect's watcher asks here instead and shows each new
# approval on the phone. Reading never decides anything: the decision is still only the tap above.

FEED_PATH = "/auth/admin/approvals.json"  # lib-hub HUB_PATHS.feed
FEED_MAX_BYTES = 262_144
FEED_MAX_ITEMS = 50
FEED_CAPS = {"tool": 120, "title": 120, "summary": 600, "time": 40}
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]+")


def _feed_text(v: Any, cap: int) -> str:
    return _CTRL_RE.sub(" ", v).strip()[:cap] if isinstance(v, str) else ""


def feed_items(body: dict[str, Any]) -> list[dict[str, Any]]:
    """The hub's feed reply → [{id, kind: approval|veto, tool, title, summary, actions, rev?, secondsLeft?, shelved?,
    createdAt, expiresAt}]. Entries need a real id; duplicates are dropped; text is capped; a held call (veto@1:
    `status: "held"` with `veto`, in `pending` or `held`) is a veto with its countdown and what the owner may do now."""
    out: list[dict[str, Any]] = []
    ids: set[str] = set()
    for e in [*(body.get("pending") if isinstance(body.get("pending"), list) else []), *(body.get("held") if isinstance(body.get("held"), list) else [])]:
        if len(out) >= FEED_MAX_ITEMS:
            break
        if not isinstance(e, dict) or not UUID_RE.match(str(e.get("id") or "")) or e["id"] in ids:
            continue
        ids.add(e["id"])
        veto = e.get("veto") if isinstance(e.get("veto"), dict) else None
        held = veto is not None and e.get("status") in ("held", None)
        item: dict[str, Any] = {"id": e["id"], "kind": "veto" if held else "approval", "tool": _feed_text(e.get("tool"), FEED_CAPS["tool"]) or "call",
                                "title": _feed_text(e.get("title"), FEED_CAPS["title"]), "summary": _feed_text(e.get("summary"), FEED_CAPS["summary"]),
                                "createdAt": _feed_text(e.get("createdAt"), FEED_CAPS["time"]), "expiresAt": _feed_text(e.get("expiresAt"), FEED_CAPS["time"])}
        rev = e.get("revision")
        if isinstance(rev, int) and not isinstance(rev, bool):
            item["rev"] = rev
        if held:
            left = veto.get("secondsLeft")
            item["secondsLeft"] = max(0, int(left)) if isinstance(left, (int, float)) and not isinstance(left, bool) else 0
            item["shelved"] = veto.get("state") == "shelved"
            acts = veto.get("actions")
            item["actions"] = [a for a in acts if a in VETO_ROUTES] if isinstance(acts, list) else ["deny"]  # a hub before decision 104: Deny only
        else:
            acts = e.get("actions")
            item["actions"] = [a for a in acts if a in PLAIN] if isinstance(acts, list) else list(PLAIN)
        out.append(item)
    return out


def owner_pending(hub: str, cred: tuple[str, str], client: httpx.Client, owner: OwnerSession = OWNER) -> dict[str, Any]:
    """The feed with the console's own owner session; a session the hub dropped is signed in again once."""
    r: dict[str, Any] = {}
    for _ in (1, 2):
        s = owner.get(hub, cred, client)
        if not s["ok"]:
            return {**s, "message": str(s.get("message", "")).replace("Nothing was decided: ", "")}
        res = client.get(f"{hub}{FEED_PATH}", headers={"Cookie": f"{COOKIE}={s['cookie']}", "Accept": "application/json"})
        body = _reply_json(res) if len(res.content) <= FEED_MAX_BYTES else {}
        if res.status_code == 200 and body.get("signedIn") is not False and body.get("admin") is not False and isinstance(body.get("pending", []), list):
            return {"ok": True, "items": feed_items(body)}
        if res.status_code == 401 or body.get("signedIn") is False:
            owner.drop(s["cookie"])
            r = {"ok": False, "code": "no_session", "status": res.status_code, "message": "axHub keeps refusing the console's sign-in session."}
            continue
        if res.status_code == 403 or body.get("admin") is False:
            return {"ok": False, "code": "not_admin", "status": res.status_code, "message": "The console's axHub sign-in is not an admin, so it can't read what waits."}
        return {"ok": False, "code": "hub_refused", "status": res.status_code, "message": f"axHub answered {res.status_code} for the approvals feed."}
    return r


# The browser's own read (Brett, Dec 20 2026: every approval and veto pops in the phone's overlay). Without the owner
# sign-in the console server can't read the feed, but Brett's signed-in console browser reads it every 5 s anyway (the
# banner). Each read is handed here (`POST seen`, his admin browser on the console's own pages only, the same rules as a
# tap) and normalised by the same `feed_items`; `pending()` uses it while it is fresh. It only *shows* what waits: a
# decision still goes only through his own tap (the relay above), and a stale or missing read shows nothing.

BROWSER_FRESH_S = 15.0  # three of the banner's 5 s reads: older and the browser stopped reading (closed, hidden)
_seen: dict[str, Any] = {}
_seen_lock = threading.Lock()


def take_browser_feed(c: wall.Caller, body: Any, now: float | None = None) -> dict[str, Any]:
    """One feed reply the admin browser read from the hub → kept for `pending()`. → {ok, count} or {ok: False, message}."""
    if not owner_may(c):
        return {"ok": False, "code": "not_owner", "message": f"{c.name} isn't one of the console's approval owners (AXF_HUB_RELAY_OWNERS)."}
    if not isinstance(body, dict) or body.get("signedIn") is False or body.get("admin") is False or not isinstance(body.get("pending", []), list):
        return {"ok": False, "code": "validation", "message": "Not the hub's approvals feed."}
    items = feed_items(body)
    with _seen_lock:
        _seen.clear()
        _seen.update({"at": time.time() if now is None else now, "by": c.name, "items": items})
    return {"ok": True, "count": len(items)}


def browser_feed(owner: str = "", now: float | None = None) -> dict[str, Any] | None:
    """The browser's last read while fresh (and for this phone's owner), else None."""
    with _seen_lock:
        seen = dict(_seen)
    if not seen or ((time.time() if now is None else now) - float(seen["at"])) > BROWSER_FRESH_S:
        return None
    if owner and not owner_may(wall.Caller(str(owner)[:80], "admin", frozenset(), "session")):
        return None
    return {"ok": True, "items": [dict(i) for i in seen["items"]], "via": "browser", "by": seen["by"]}


@router.post("/seen")
async def post_seen(request: Request) -> dict[str, Any]:
    c = _admin_browser(request)
    if not wall.same_origin(request):
        raise HTTPException(403, "Only from the console's own pages")
    if "application/json" not in (request.headers.get("content-type") or ""):
        raise HTTPException(415, "Send JSON")
    raw = await request.body()
    if len(raw) > FEED_MAX_BYTES + 64:
        raise HTTPException(413, "The feed is too large")
    try:
        b = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "Send JSON") from None
    return take_browser_feed(c, (b if isinstance(b, dict) else {}).get("feed"))


class PhoneTapRelay:
    version = "approvals-relay@1"

    def pending(self, owner: str = "", client: httpx.Client | None = None) -> dict[str, Any]:
        """What waits on the hub right now: {ok, items} or {ok: False, code, message}. Read only, server side only
        (no route, MCP tool or CLI command reaches it), with the console's owner sign-in and the same owner rule as a
        tap: `owner` is the paired phone's owner. Without that sign-in (or when it can't read), Brett's console
        browser's last read stands in while it is fresh (`via: "browser"`, `POST seen`)."""
        hub, cred = hub_base(), owner_credential()
        if not hub or not cred or not owner_may(wall.Caller(str(owner or "")[:80], "admin", frozenset(), "session")):
            return browser_feed(owner) or {"ok": False, "code": "no_credential", "message": "The console has no axHub owner sign-in (AXF_HUB_RELAY_USER / AXF_HUB_RELAY_PASSWORD) and no console browser is reading the feed, so it can't see what waits on axHub."}
        try:
            if client is not None:
                r = owner_pending(hub, cred, client)
            else:
                with httpx.Client(timeout=TIMEOUT_S, follow_redirects=False) as c:
                    r = owner_pending(hub, cred, c)
        except httpx.HTTPError as e:
            r = {"ok": False, "code": "unreachable", "message": f"Couldn't reach axHub ({type(e).__name__})."}
        return r if r.get("ok") else (browser_feed(owner) or r)

    def decide_from_phone_tap(self, tap: dict[str, Any], client: httpx.Client | None = None) -> dict[str, Any]:
        why = phone_tap_errors(tap)
        if why:
            _log({"by": "phone", "id": str((tap or {}).get("approvalId", ""))[:40], "action": str((tap or {}).get("decision", ""))[:20], "ok": False, "via": "phone", "code": "denied"})
            return {"ok": False, "code": "denied", "message": why}
        owner = str(tap.get("owner") or "")[:80]
        action = PHONE_ACTIONS[tap["prompt"]][tap["decision"]]
        hub, cred = hub_base(), owner_credential()
        if not hub or not cred or not owner_may(wall.Caller(owner, "admin", frozenset(), "session")):
            r = {"ok": False, "code": "no_credential", "message": "Nothing was decided: the console has no axHub owner sign-in for this phone's owner. Open the approval on axHub instead."}
        else:
            try:
                if client is not None:
                    r = owner_decision(hub, cred, tap["approvalId"], action, tap.get("rev"), client)
                else:
                    with httpx.Client(timeout=TIMEOUT_S, follow_redirects=False) as c:
                        r = owner_decision(hub, cred, tap["approvalId"], action, tap.get("rev"), c)
            except httpx.HTTPError as e:
                r = {"ok": False, "code": "unreachable", "message": f"Couldn't reach axHub ({type(e).__name__}). Nothing was decided."}
        _log({"by": owner or "phone", "id": tap["approvalId"], "action": action, "ok": r["ok"], "via": "phone", "device": str(tap.get("deviceId", ""))[:64], "status": r.get("status"), "code": r.get("code", "")})
        return {**r, "via": "phone", "action": action}


plugin_services.provide("approvals-relay@1", PhoneTapRelay(), folder=FOLDER)
