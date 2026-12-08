"""Console control REST (console-control@1, framework/spec/CONSOLE-CONTROL.md): /api/console-control/*.

    GET  /targets?under=&kinds=&source=     every addressable target (the open console's live list, else the static inventory)
    GET  /state?address=                    the console's live state, or one target's state
    POST /do        {verb, address?, value?, confirm?, options?, scroll?, query?, by?, reason?, to?}   any verb
    GET  /search?q=&kinds=&limit=           ranked hits, each with its address (POST {q, kinds, limit} too)
    POST /focus     {address, options?}     bring a target into view (opens its screen, tab, row first) and highlight it
    POST /scroll    {dir, amount?, to?, address?}   scroll the active pane (or the pane of `address`)
    POST /plugins/{id}/enable|disable  {force?, by?}  turn a plugin on / off (server-side, no browser needed)
    POST /voice     {text, to?}             a spoken phrase → its command, run; `say` = the line to speak back
    POST /driver/{find|click|type|toggle|pick|scroll|menu}  {query | name, in? (or within), role?, nth?, value?, scroll?, options?,
                    confirm?, reason?, by?, to?, timeoutS?}   the UI driver (ui-driver@1): anything on screen by what it says
    GET  /resolve?name=                     a plugin or screen by display name or alias → its address (ambiguous / not_found say so)
    POST /open-by-name {name, focus?, to?}  resolve, then open it in the live console (= console_show / console_open by name)
    GET  /driver/elements?in=&role=        what is on screen now (ui-elements@1); refs work in the next command
    POST /ui        {verb, query, …}        the same driver, verb in the body (CONSOLE-CONTROL.md → Transports)

Commands that need the page go to the open console over the console-commands relay (console-commands@1 `control`); the
answer is the console's own envelope with its live `state`. No console open → 503 `unavailable` with `openUrl`.
Server-side settings, plugin toggles, and search / targets / state of the static inventory answer without a browser.
"""
from __future__ import annotations

import json
import re
import os
import re
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

import console_control as cc

VERBS = ("open", "state", "press", "set", "scroll", "focus", "search", "list", "plugin.enable", "plugin.disable")
SCROLL_DIRS = ("up", "down", "page-up", "page-down", "top", "bottom", "to")  # = CONSOLE_CONTROL_SCROLL_DIRS
OWNER = "owner"
CONSOLE_URL = (os.environ.get("AXF_CONSOLE_PUBLIC_URL") or "https://console.amberxai.com").rstrip("/")


# ---------------------------------------------------------------------- guards (policy, permission, rate, audit)

# = CONSOLE_CONTROL_VERBS in core/engines/console-control-rules.mjs (effect, control@1 permission)
VERB_RULES: dict[str, tuple[str, str]] = {
    "open": ("navigate", "control.console.navigate"), "state": ("read", "control.console.read"), "press": ("write", "control.console.write"),
    "set": ("write", "control.console.write"), "scroll": ("navigate", "control.console.navigate"), "focus": ("navigate", "control.console.navigate"),
    "search": ("read", "control.console.read"), "list": ("read", "control.console.read"),
    "plugin.enable": ("write", "control.plugins.write"), "plugin.disable": ("write", "control.plugins.write"),
    # the UI driver (ui-driver@1); `scroll` is shared with console-control and navigates in both
    "find": ("read", "control.console.read"), "elements": ("read", "control.console.read"),
    "click": ("write", "control.console.write"), "type": ("write", "control.console.write"),
    "toggle": ("write", "control.console.write"), "pick": ("write", "control.console.write"),
    "open-menu": ("navigate", "control.console.navigate"),
}
RATE_WINDOW_S = 10.0
RATE_MAX = 120         # commands per caller per window (reads and navigation)
RATE_MAX_WRITE = 20    # state-changing commands per caller per window
DATA_DIR = Path(os.environ.get("AXF_CONSOLE_CONTROL_DATA_DIR") or cc.APP.parent.parent / ".axf-console" / "console-control")
AUDIT_FILE = DATA_DIR / "audit.jsonl"
POLICY_FILE = cc.APP / "src" / "assets" / "uac-policy" / "console-access.json"
_rate: dict[str, deque[tuple[float, bool]]] = {}
_rate_lock = threading.Lock()
_audit_lock = threading.Lock()


def policy_of(cmd: dict[str, Any]) -> dict[str, Any]:
    """The axHub policy tag of a command (CONTROL.md → Recommended axHub policy): reads and navigation `allow` (never a
    veto countdown), writes `veto`, destructive presses `confirm`, deciding presses `person` (never by command)."""
    effect, requires = VERB_RULES.get(cmd.get("verb", ""), ("write", "control.console.write"))
    if cmd.get("verb") == "press" and cmd.get("address") == cc.PLACE_ADDRESS:
        # putting the saved place back only moves the screen (view, tabs, scroll): navigation, not a write
        effect, requires = VERB_RULES["open"]
    tag = "allow" if effect in ("read", "navigate") else "veto"
    destructive = False
    if cmd.get("$axf") == DRIVER_FRAME and cmd.get("confirm") and effect == "write":
        tag, destructive = "confirm", True
    if cmd.get("verb") == "press":
        word = str(cmd.get("address") or "").rsplit("/", 1)[-1].split(":", 1)[-1]
        spec = cc.press_spec(str(cmd.get("address") or ""))
        if bool(spec and spec.get("personOnly")) or bool(cc.DECIDING_RE.search(word)):
            tag = "person"
        elif bool(spec and spec.get("destructive")) or bool(cc.DESTRUCTIVE_RE.search(word)):
            tag, destructive = "confirm", True
    return {"tag": tag, "effect": effect, "readOnly": effect in ("read", "navigate"), "destructive": destructive, "requires": requires}


def _role_grants(role: str) -> set[str]:
    try:
        roles = json.loads(POLICY_FILE.read_text()).get("data", {}).get("roles", [])
    except (OSError, ValueError):
        return set()
    r = next((x for x in roles if x.get("id") == role), None)
    return set(r.get("permissions") or []) if r else set()


def grants_of(request: Request) -> set[str]:
    """The console token and hub admins = everything; a hub user = their own perms plus their role's grants."""
    user = getattr(request.state, "axf_user", None)
    if user is None or getattr(user, "admin", False):
        return {"*"}
    return set(getattr(user, "perms", ()) or ()) | _role_grants(str(getattr(user, "role", "") or ""))


def granted(grants: set[str], perm: str) -> bool:
    """`*`, the permission itself, or a wildcard above it (`control.*`, `control.console.*`)."""
    if "*" in grants or perm in grants:
        return True
    parts = perm.split(".")
    return any(".".join(parts[:i]) + ".*" in grants for i in range(1, len(parts)))


def check_rate(who: str, write: bool, now: float | None = None) -> None:
    """At most RATE_MAX commands (RATE_MAX_WRITE state-changing ones) per caller per RATE_WINDOW_S. Raises unavailable."""
    t = now if now is not None else time.monotonic()
    with _rate_lock:
        q = _rate.setdefault(who, deque())
        while q and q[0][0] <= t - RATE_WINDOW_S:
            q.popleft()
        writes = sum(1 for _, w in q if w)
        if len(q) >= RATE_MAX or (write and writes >= RATE_MAX_WRITE):
            retry = max(0.1, RATE_WINDOW_S - (t - q[0][0])) if q else RATE_WINDOW_S
            raise cc.ControlError("unavailable", f"too many console-control commands: at most {RATE_MAX_WRITE if write else RATE_MAX} per {int(RATE_WINDOW_S)} s; try again in {retry:.1f} s",
                                  because="rate limit", retryAfterS=round(retry, 1))
        q.append((t, write))


def _shown_value(cmd: dict[str, Any]) -> Any:
    """The value for the audit line: never a secret setting's, and short."""
    if "value" not in cmd:
        return None
    spec = cc.setting_spec(str(cmd.get("address") or "")) if cmd.get("verb") == "set" else None
    if spec and spec.get("type") == "secret":
        return "(hidden)"
    v = cmd["value"]
    text = v if isinstance(v, str) else json.dumps(v, default=str)
    return text[:200]


def audit(cmd: dict[str, Any], r: dict[str, Any], by: str, audience: str, policy: dict[str, Any]) -> None:
    """One line per command: data/audit.jsonl and the console's terminal log."""
    q = cmd.get("query") if isinstance(cmd.get("query"), dict) else {}
    line = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "by": by, "audience": audience, "verb": cmd.get("verb"), "address": cmd.get("address") or q.get("target"),
            "value": _shown_value(cmd), "query": q.get("q") or q.get("name") or q.get("text") or q.get("label") or q.get("ref"), "reason": cmd.get("reason"), "policy": policy["tag"],
            "ok": bool(r.get("ok")), "code": r.get("code"), "source": r.get("source") or ("console" if r.get("client") else None), "client": r.get("client")}
    line = {k: v for k, v in line.items() if v not in (None, "")}
    try:
        with _audit_lock:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            with AUDIT_FILE.open("a", encoding="utf-8") as f:
                f.write(json.dumps(line, ensure_ascii=False) + "\n")
    except OSError:
        pass
    try:
        import console_context
        if console_context.log is not None:
            console_context.log("console-control", f"{by}: {cmd.get('verb')} {line.get('address') or line.get('query') or ''} → {'ok' if r.get('ok') else r.get('code')}")
    except Exception:  # noqa: BLE001 — tests without the console
        pass


def guarded(cmd: dict[str, Any], by: str, audience: str, grants: set[str], to: str = "recent") -> dict[str, Any]:
    """Permission, rate, then run; the answer carries its policy tag and is audited."""
    policy = policy_of(cmd)
    try:
        if not granted(grants, policy["requires"]):
            raise cc.ControlError("denied", f"{cmd['verb']} needs {policy['requires']}", requires=policy["requires"])
        if policy["tag"] == "person":
            raise cc.ControlError("denied", f"{cmd.get('address')} is a decision only Brett makes with his own tap", requires="person", personOnly=True)
        check_rate(f"{audience}|{by}", not policy["readOnly"])
        r = run(cmd, by, audience, to)
    except cc.ControlError as e:
        r = e.envelope()
    r = {**r, "policy": {k: policy[k] for k in ("tag", "effect", "readOnly", "destructive")}}
    audit(cmd, r, by, audience, policy)
    return r


def _relay() -> Any:
    try:
        import plugin_services
        return plugin_services.get("console-commands@1")
    except Exception:  # noqa: BLE001 — tests without the console
        return None


def audience_of(request: Request) -> tuple[str, str]:
    """(audience, name): the console token and hub admins reach the owner's consoles; a hub user only their own."""
    user = getattr(request.state, "axf_user", None)
    if user is None:
        return OWNER, "console"
    name = str(getattr(user, "name", "") or "console")
    return (OWNER if getattr(user, "admin", False) else f"user:{name}"), name


def answer(r: dict[str, Any]) -> JSONResponse:
    status = 200 if r.get("ok") else 429 if r.get("because") == "rate limit" else cc.STATUS.get(str(r.get("code") or "unexpected"), 500)
    headers = {"X-AXF-Policy": str(r["policy"]["tag"])} if isinstance(r.get("policy"), dict) else {}
    if r.get("retryAfterS"):
        headers["Retry-After"] = str(int(float(r["retryAfterS"]) + 0.999))
    return JSONResponse(r, status_code=status, headers=headers)


def fail(e: cc.ControlError) -> JSONResponse:
    return answer(e.envelope())


async def _body(request: Request) -> dict[str, Any]:
    try:
        b = await request.json()
        return b if isinstance(b, dict) else {}
    except Exception:  # noqa: BLE001 — empty or non-JSON = no fields
        return {}


def normalize(b: dict[str, Any]) -> dict[str, Any]:
    """A command from a request body, checked for shape (the console checks it fully). Raises invalid."""
    verb = str(b.get("verb") or "").strip()
    if verb not in VERBS:
        raise cc.ControlError("invalid", f"verb must be one of {', '.join(VERBS)}", field="verb")
    cmd: dict[str, Any] = {"$axf": cc.FRAME, "verb": verb}
    address = str(b.get("address") or "").strip()
    # fix-pr@1: row:<build>/fix-pr:<n> is the deep link of a build's fix PR; its address is row:<build>/step:fix-pr-<n>
    address = re.sub(r"(^|/)fix-pr:(\d+)$", r"\1step:fix-pr-\2", address, flags=re.I)
    if address:
        cmd["address"] = address
    elif verb in ("open", "press", "set", "focus", "plugin.enable", "plugin.disable"):
        raise cc.ControlError("invalid", f"{verb} needs an address", field="address")
    for k in ("value", "options", "confirm", "reason"):
        if k in b and b[k] not in (None, ""):
            cmd[k] = b[k]
    if verb == "scroll":
        s = b.get("scroll") if isinstance(b.get("scroll"), dict) else {k: b[k] for k in ("dir", "amount", "to") if k in b}
        if str(s.get("dir") or "") not in SCROLL_DIRS:
            raise cc.ControlError("invalid", f"scroll.dir must be one of {', '.join(SCROLL_DIRS)}", field="scroll.dir")
        if s.get("dir") == "to" and not s.get("to"):
            raise cc.ControlError("invalid", "scroll to needs scroll.to (an address)", field="scroll.to")
        cmd["scroll"] = {k: v for k, v in s.items() if k in ("dir", "amount", "to") and v not in (None, "")}
    if verb == "search":
        q = b.get("query") if isinstance(b.get("query"), dict) else {"q": b.get("q"), "kinds": b.get("kinds"), "limit": b.get("limit")}
        if not str(q.get("q") or "").strip():
            raise cc.ControlError("invalid", "search needs words (query.q)", field="query.q")
        cmd["query"] = {k: v for k, v in q.items() if v not in (None, "", [])}
    return cmd


def server_side(cmd: dict[str, Any], by: str) -> dict[str, Any] | None:
    """Commands that need no browser: plugin toggles and server-run settings. Prechecks for the rest (refusals that
    don't depend on the page: owner-only settings, deciding / destructive presses). A build row's archive / unarchive /
    hold / delete runs here too, on the orchestrator's command, whatever the row's profile tag. None = send it to the
    console."""
    verb, address = cmd["verb"], cmd.get("address", "")
    if verb in ("plugin.enable", "plugin.disable"):
        return cc.toggle_plugin(address, verb == "plugin.enable", by=by, force=bool(cmd.get("value") == "force" or (cmd.get("options") or {}).get("force")))
    if verb in ("set", "state") and address:
        spec = cc.setting_spec(address)
        if spec is not None:
            if verb == "state" and spec.get("runs") == "server":
                return cc.ok("state", spec["address"], state=cc.setting_state(spec))
            if verb == "set":
                if spec.get("runs") == "server":
                    return cc.set_server_setting(spec, cmd.get("value"), by)
                cc.refuse_person_only(spec, cmd.get("value"))
        if verb == "set" and address.rsplit("/", 1)[-1].startswith("plugin:"):
            on = str(cmd.get("value")).strip().lower() in cc.TRUE_WORDS
            return cc.toggle_plugin(address, on, by=by)
        if verb == "state" and address.rsplit("/", 1)[-1].startswith("plugin:"):
            p = cc.plugin_spec(address)
            if p is not None:
                return cc.ok("state", p["address"], state=cc.plugin_state(p))
    if verb == "press":
        cc.check_press(cc.press_spec(address), address, cmd.get("confirm"))
        # a build row's archive / unarchive / hold / delete: the orchestrator's own command, any profile tag
        why = cmd.get("reason")
        why = (why.get("title") or why.get("description") or "") if isinstance(why, dict) else why
        done = cc.press_build_row(address, by=by, why=str(why or ""))
        if done is not None:
            return done
    return None


def to_console(cmd: dict[str, Any], by: str, audience: str, to: str = "recent") -> dict[str, Any]:
    relay = _relay()
    if relay is None or not hasattr(relay, "control"):
        return {"$axf": cc.FRAME, "ok": False, "code": "unavailable", "because": "no relay",
                "message": "the Console commands plugin is off, so no console can be reached (turn it on in Settings › Plugins)", "openUrl": CONSOLE_URL + "/"}
    return relay.control(cmd, by, audience, to)


def run(cmd: dict[str, Any], by: str, audience: str, to: str = "recent") -> dict[str, Any]:
    """One command: server-side when it can be, else the open console; read-only verbs fall back to the inventory."""
    try:
        r = server_side(cmd, by)
    except cc.ControlError as e:
        return e.envelope()
    if r is not None:
        return {**r, "source": "server"}
    out = to_console(cmd, by, audience, to)
    if out.get("ok") or out.get("code") != "unavailable":
        return out
    # no console open: what the inventory can answer, it answers (marked), with the link to open the console
    link = {"openUrl": out.get("openUrl")} if out.get("openUrl") else {}
    try:
        if cmd["verb"] == "search":
            q = cmd["query"]
            return cc.ok("search", hits=cc.search(q.get("q", ""), q.get("kinds"), q.get("limit")), source="inventory", console=False, **link)
        if cmd["verb"] == "list":
            return cc.ok("list", targets=_static(cmd.get("address")), source="inventory", console=False, **link)
        if cmd["verb"] == "state" and not cmd.get("address"):
            return {**out, "state": None}
    except cc.ControlError as e:
        return e.envelope()
    return out


def _static(under: str | None, kinds: list[str] | None = None) -> list[dict[str, Any]]:
    ts = cc.static_targets()
    if under:
        ts = [t for t in ts if t["address"] == under or t["address"].startswith(under + "/") or t["address"].startswith(under + "=")]
    if kinds:
        ts = [t for t in ts if t.get("kind") in kinds]
    return ts


def targets(under: str = "", kinds: list[str] | None = None, source: str = "auto", by: str = "console", audience: str = OWNER, grants: set[str] | None = None) -> dict[str, Any]:
    """Every addressable target: the open console's live list (source console / auto), else the static inventory."""
    if source != "inventory":
        live = guarded({"$axf": cc.FRAME, "verb": "list", **({"address": under} if under else {})}, by, audience, grants if grants is not None else {"*"})
        if live.get("ok") and live.get("source") != "inventory":
            ts = [t for t in live.get("targets") or [] if not kinds or t.get("kind") in kinds]
            return {"$axf": cc.TARGETS_FRAME, "ok": True, "source": "console", "client": live.get("client"), "view": live.get("view"), "targets": ts, "state": live.get("state")}
        if source == "console":
            return live if not live.get("ok") else {**live, "ok": False, "code": "unavailable", "because": "no console open", "message": "no console open: open the console (openUrl), then ask again"}
    return {"$axf": cc.TARGETS_FRAME, "ok": True, "source": "inventory", "targets": _static(under or None, kinds), "counts": cc.inventory().get("counts", {})}


def command(b: dict[str, Any], by: str = "", audience: str = OWNER, grants: set[str] | None = None) -> dict[str, Any]:
    """One command from a body ({verb, address, value, …, to}) → the guarded answer (what /do answers; MCP and the CLI use it)."""
    try:
        cmd = normalize(b)
    except cc.ControlError as e:
        return e.envelope()
    return guarded(cmd, str(b.get("by") or by or "api")[:80], audience, grants if grants is not None else {"*"}, str(b.get("to") or "recent"))


def voice(text: str, by: str = "voice", audience: str = OWNER, grants: set[str] | None = None, to: str = "recent") -> dict[str, Any]:
    """A spoken phrase → its command (console_control.voice_intent), words resolved by the same search, then run with the
    same guards. The answer carries `heard`, `intent`, `command` and `say` (the line to speak back)."""
    g = grants if grants is not None else {"*"}
    # "check console reach" / "is everything reachable by voice": the reach walker's last result (read-only, no screen change)
    if re.match(r"^(?:check|run|show)?\s*(?:the\s+)?(?:console\s+)?reach(?:\s+check|\s+walk)?$|^(?:is|can)\s+every(?:thing| part)(?: of the console)?\s+(?:be\s+)?reach(?:able|ed)(?: by voice)?$", cc.clean_phrase(text) or ""):
        r = reach()
        if r.get("counts"):
            c = r["counts"]
            say = (f"{c['unreachable']} unreachable, {c['unlabeled']} unlabeled, {c['ambiguous'] + c['outranked']} ambiguous, "
                   f"{c['failedScreens']} screens that did not open; " + ("at or under the baseline." if r.get("ok") else "over the baseline."))
        else:
            say = "There is no reach walk yet."
        return {**r, "heard": text, "intent": {"verb": "reach"}, "command": {"verb": "reach"}, "say": say}
    intent = cc.voice_intent(text)
    if intent is None:
        return {"$axf": cc.FRAME, "ok": False, "code": "invalid", "message": "not a console command", "heard": text, "intent": None, "say": "That isn't a console command I know."}

    def by_driver(d: dict[str, Any]) -> dict[str, Any]:
        """The UI driver for what the phrase names on screen (REST /driver/{verb}, same guards)."""
        body = {k: d[k] for k in ("query", "value", "menu") if k in d}
        ans = driver(str(d.get("verb") or ""), {**body, "to": to}, by, audience, g)
        return {**ans, "heard": text, "intent": intent, "command": {"verb": "driver", "driver": d}, "say": cc.voice_reply({**intent, "verb": "driver"}, ans)}

    if intent["verb"] == "driver":
        return by_driver(intent["driver"])
    # "open <name>": any plugin or screen by its display name or alias; ambiguity is asked back, never guessed
    f = intent.get("find") or {}
    if intent["verb"] == "open" and "plugin" in (f.get("kinds") or []) and not intent.get("within"):
        res = resolve(f.get("q", ""))
        if res.get("ok"):
            ans = guarded({"$axf": cc.FRAME, "verb": "open", "address": res["address"]}, by, audience, g, to)
            return {**ans, "heard": text, "intent": intent, "resolved": {k: res[k] for k in ("address", "label", "kind", "matchedBy") if k in res},
                    "command": {"verb": "open", "address": res["address"]}, "say": cc.voice_reply(intent, ans, res.get("label", ""))}
        if res.get("code") == "ambiguous":
            labels = [c["label"] for c in res["candidates"]]
            return {**res, "heard": text, "intent": intent, "say": f"Which one: {', '.join(labels[:-1])} or {labels[-1]}?" if len(labels) > 1 else f"Did you mean {labels[0]}?"}
    hit: dict[str, Any] | None = None
    if intent.get("find"):
        r = guarded({"$axf": cc.FRAME, "verb": "search", "query": {"q": intent["find"]["q"], "kinds": intent["find"]["kinds"], "limit": 10}}, by, audience, g, to)
        hits = r.get("hits") or []
        within = intent.get("within")
        hit = next((h for h in hits if within and h["address"].startswith(within + "/")), None) or (hits[0] if hits else None)
        if hit is None and intent.get("driver") and r.get("ok"):
            return by_driver(intent["driver"])  # not a registered target: whatever is on screen by that name
        if hit is None:
            return {"$axf": cc.FRAME, "ok": False, "code": "not_found", "message": f"nothing called {intent['find']['q']}", "heard": text, "intent": intent,
                    "say": f"I couldn't find {intent['find']['q']}.", **({"openUrl": r["openUrl"]} if r.get("openUrl") else {})}
    cmd = {"$axf": cc.FRAME, **cc.intent_command(intent, hit["address"] if hit else None)}
    if hit and hit.get("value") is not None and cmd["verb"] in ("open", "press"):
        cmd["verb"], cmd["value"] = "press", hit["value"]
    ans = guarded(cmd, by, audience, g, to)
    return {**ans, "heard": text, "intent": intent, "command": {k: v for k, v in cmd.items() if k != "$axf"}, "say": cc.voice_reply(intent, ans, (hit or {}).get("label", ""))}


# ---------------------------------------------------------------------- the UI driver (ui-driver@1)

DRIVER_FRAME = "ui-driver@1"
# REST / MCP / CLI verb → the driver's verb (`menu` is the short name of open-menu)
DRIVER_VERBS = {"find": "find", "click": "click", "type": "type", "toggle": "toggle", "pick": "pick", "scroll": "scroll", "menu": "open-menu", "open-menu": "open-menu", "elements": "elements"}
DRIVER_QUERY_KEYS = ("name", "text", "label", "ariaLabel", "target", "ref", "role", "in", "nth")
DRIVER_NEEDS_QUERY = ("click", "type", "toggle", "pick", "open-menu")
DRIVER_TIMEOUT_S = 20.0
DRIVER_TIMEOUT_MAX_S = 60.0
# approval surfaces (= UI_DRIVER_GUARD_SCOPES) and the decision words (= the engine's guard); never driven, whatever the page says
GUARD_SCOPES = ("approval", "approvals")
DECIDING_WORDS = ("approve", "deny", "veto", "reject")


def driver_normalize(verb: str, b: dict[str, Any]) -> dict[str, Any]:
    """A ui-driver@1 command from a REST / MCP / CLI body. `query` may be a string (a name), an object, or spread on the
    body (`name`, `in`, `role`, `nth`, `target`, `ref`). Raises invalid; the engine in the console checks the rest."""
    v = DRIVER_VERBS.get(str(verb or "").strip().lower())
    if v is None:
        raise cc.ControlError("invalid", f"verb must be one of {', '.join(k for k in DRIVER_VERBS if k != 'open-menu')}", field="verb")
    cmd: dict[str, Any] = {"$axf": DRIVER_FRAME, "verb": v}
    raw = b.get("query")
    if isinstance(raw, str) and raw.strip():
        q: dict[str, Any] = {"name": raw.strip()}
    elif isinstance(raw, dict):
        q = {k: raw[k] for k in DRIVER_QUERY_KEYS if raw.get(k) not in (None, "")}
    else:
        q = {}
    for k in DRIVER_QUERY_KEYS:
        if k not in q and b.get(k) not in (None, ""):
            q[k] = b[k]
    # `within` is `in` where a language can't use the word (MCP / Python arguments); both are taken everywhere
    for src in (raw if isinstance(raw, dict) else {}, b):
        if "in" not in q and src.get("within") not in (None, ""):
            q["in"] = src["within"]
    if "nth" in q:
        try:
            q["nth"] = int(q["nth"])
        except (TypeError, ValueError):
            raise cc.ControlError("invalid", "nth must be a whole number (1 = the first)", field="nth") from None
    if v == "elements":
        cmd.update({k: q[k] for k in ("in", "role") if k in q})
        return cmd
    if q:
        cmd["query"] = q
    named = any(q.get(k) not in (None, "") for k in ("name", "text", "label", "ariaLabel", "target", "ref"))
    if v in DRIVER_NEEDS_QUERY and not named:
        raise cc.ControlError("invalid", f"{verb} needs something to name the element (query, name, target or ref)", field="query")
    if v == "type" and not isinstance(b.get("value"), str):
        raise cc.ControlError("invalid", "type needs value (the text)", field="value")
    if v == "pick" and b.get("value") in (None, ""):
        raise cc.ControlError("invalid", "pick needs value (the option)", field="value")
    if v == "toggle" and "value" in b and b["value"] is not None:
        val = b["value"]
        if isinstance(val, str):
            low = val.strip().lower()
            val = True if low in cc.TRUE_WORDS else False if low in ("false", "off", "no", "0", "disable", "disabled") else "toggle" if low == "toggle" else val
        if val not in (True, False, "toggle"):
            raise cc.ControlError("invalid", "toggle value is true, false or \"toggle\"", field="value")
        cmd["value"] = val
    elif "value" in b and b["value"] not in (None, ""):
        cmd["value"] = b["value"]
    if v == "scroll":
        sc = b.get("scroll") if isinstance(b.get("scroll"), dict) else {k: b[k] for k in ("dir", "amount") if k in b}
        if sc.get("dir") is None and named:
            sc = {"dir": "to"}
        if str(sc.get("dir") or "") not in SCROLL_DIRS:
            raise cc.ControlError("invalid", f"scroll.dir must be one of {', '.join(SCROLL_DIRS)}", field="scroll.dir")
        cmd["scroll"] = {k: sc[k] for k in ("dir", "amount") if sc.get(k) not in (None, "")}
    for k in ("options", "confirm", "reason"):
        if b.get(k) not in (None, "", {}):
            cmd[k] = b[k]
    if v == "open-menu" and b.get("menu") in ("popup", "context"):
        cmd["options"] = {**(cmd.get("options") or {}), "menu": b["menu"]}
    return cmd


def _first_word(s: Any) -> str:
    w = str(s or "").strip().lower().split()
    return w[0] if w else ""


def driver_precheck(cmd: dict[str, Any]) -> None:
    """Refusals that don't need the page, server-side as well as in the console: approvals and decisions are Brett's own
    tap, owner-only settings his own click (CONSOLE-CONTROL.md → What is never drivable). `find` / `elements` still read."""
    if cmd.get("verb") in ("find", "elements", "scroll"):
        return
    q = cmd.get("query") or {}
    scope = str(q.get("in") or "").strip().lower()
    if scope in GUARD_SCOPES:
        raise cc.ControlError("denied", "approvals are decisions only Brett makes with his own tap", requires="person", personOnly=True, guard="person")
    for k in ("name", "text", "label", "ariaLabel"):
        if _first_word(q.get(k)) in DECIDING_WORDS:
            raise cc.ControlError("denied", f"{q[k]} is a decision only Brett makes with his own tap", requires="person", personOnly=True, guard="person")
    target = str(q.get("target") or "")
    if target:
        leaf = target.rsplit("/", 1)[-1]
        if leaf.startswith("setting:"):
            spec = cc.setting_spec(target)
            if spec is not None and (spec.get("personOnly") or spec.get("ownerOnly")):
                raise cc.ControlError("denied", f"{spec.get('label') or spec.get('key')} is owner-only: only Brett's own click in the console changes it", requires="person", personOnly=True, guard="owner")
        else:
            spec = cc.press_spec(target)
            if bool(spec and spec.get("personOnly")) or cc.DECIDING_RE.search(leaf.split(":", 1)[-1]):
                raise cc.ControlError("denied", f"{(spec or {}).get('label') or leaf} is a decision only Brett makes with his own tap", requires="person", personOnly=True, guard="person")


def driver_run(cmd: dict[str, Any], by: str, audience: str, grants: set[str], to: str = "recent", timeout_s: float | None = None) -> dict[str, Any]:
    """Precheck, then the guarded relay to the live console, bounded by a timeout (the relay tries consoles in turn; a page
    that never answers must not hold the caller). No console open → unavailable with openUrl."""
    try:
        driver_precheck(cmd)
    except cc.ControlError as e:
        r = {**e.envelope(), "$axf": DRIVER_FRAME, "verb": cmd.get("verb")}
        policy = policy_of(cmd)
        audit(cmd, r, by, audience, {**policy, "tag": "person"})
        return {**r, "policy": {"tag": "person", "effect": policy["effect"], "readOnly": policy["readOnly"], "destructive": False}}
    limit = min(max(float(timeout_s or DRIVER_TIMEOUT_S), 1.0), DRIVER_TIMEOUT_MAX_S)
    box: dict[str, Any] = {}
    t = threading.Thread(target=lambda: box.__setitem__("r", guarded(cmd, by, audience, grants, to)), daemon=True, name="ui-driver")
    t.start()
    t.join(limit)
    if "r" not in box:
        return {"$axf": DRIVER_FRAME, "ok": False, "code": "unavailable", "because": "timeout", "verb": cmd.get("verb"),
                "message": f"the console did not answer within {limit:.0f} s (it may still be carrying the command out)", "openUrl": CONSOLE_URL + "/"}
    r = box["r"]
    return r if r.get("$axf") else {**r, "$axf": DRIVER_FRAME}


def driver(verb: str, b: dict[str, Any], by: str = "", audience: str = OWNER, grants: set[str] | None = None) -> dict[str, Any]:
    """One driver command from a body (what /driver/{verb} answers; MCP and the CLI use it too)."""
    try:
        cmd = driver_normalize(verb, b)
    except cc.ControlError as e:
        return {**e.envelope(), "$axf": DRIVER_FRAME}
    who = str(b.get("by") or by or "api")[:80]
    timeout = b.get("timeoutS")
    try:
        timeout_f = float(timeout) if timeout not in (None, "") else None
    except (TypeError, ValueError):
        timeout_f = None
    return driver_run(cmd, who, audience, grants if grants is not None else {"*"}, str(b.get("to") or "recent"), timeout_f)


def resolve(name: str) -> dict[str, Any]:
    """A name → the address to open (console_control.resolve_name), as a console-control@1 envelope."""
    try:
        r = cc.resolve_name(name)
    except cc.ControlError as e:
        return e.envelope()
    return {"$axf": cc.FRAME, "verb": "resolve", **r}


def open_by_name(name: str, by: str = "api", audience: str = OWNER, grants: set[str] | None = None, to: str = "recent", focus: str = "") -> dict[str, Any]:
    """Resolve a plugin or screen by name, then open it (focused) in the live console. An ambiguous or unknown name is
    answered as such (candidates / nearest), never guessed."""
    r = resolve(name)
    if not r.get("ok"):
        return r
    address = f"{r['address']}/{focus}" if focus else r["address"]
    ans = guarded({"$axf": cc.FRAME, "verb": "focus", "address": address}, by, audience, grants if grants is not None else {"*"}, to)
    return {**ans, "resolved": {k: r[k] for k in ("name", "address", "label", "kind", "matchedBy", "via") if k in r}}


def _kinds(v: str | None) -> list[str] | None:
    ks = [k.strip() for k in (v or "").split(",") if k.strip()]
    return ks or None


def reach(walk: bool = False, only: str = "", limit: int = 0, deep: int | None = None, timeout: float = 2700) -> dict[str, Any]:
    """The reach check (framework/cli/check-console-reach.mjs): the last walker report against the ratchet baseline, or
    (walk=True) a fresh walk of the built console first. Same answer as `axf console reach --json` and MCP console_reach."""
    import subprocess
    root = Path(os.environ.get("AXF_ROOT") or Path(__file__).resolve().parents[3])
    cli = root / "framework" / "cli" / "check-console-reach.mjs"
    if not cli.exists():
        return {"ok": False, "code": "unavailable", "message": f"no reach check at {cli}"}
    args = ["node", str(cli), "--json"]
    if not walk:
        args += ["--report", str(root / "apps" / "console-web" / ".reach-walk" / "report.json")]
    if only:
        args += ["--only", only]
    if limit:
        args += ["--limit", str(int(limit))]
    if deep is not None:
        args += ["--deep", str(int(deep))]
    try:
        p = subprocess.run(args, cwd=root, capture_output=True, text=True, timeout=timeout)
        r = json.loads(p.stdout or "{}")
    except (subprocess.TimeoutExpired, ValueError, OSError) as e:
        return {"ok": False, "code": "unavailable", "message": f"reach check failed: {e}"}
    if r.get("skipped"):
        return {"ok": False, "code": "unavailable", "message": r.get("reason") or "no walker report (run with walk=true)", **r}
    return {**r, "ok": bool(r.get("ok"))}


def router_for(auth: Any) -> APIRouter:
    from fastapi import Depends
    r = APIRouter(prefix="/api/console-control", dependencies=[Depends(auth)])

    async def go(request: Request, cmd: dict[str, Any], to: str = "recent") -> JSONResponse:
        audience, name = audience_of(request)
        by = str(cmd.pop("by", "") or "") or name
        return answer(await run_in_threadpool(guarded, cmd, by, audience, grants_of(request), to))

    async def from_body(request: Request, b: dict[str, Any]) -> JSONResponse:
        try:
            cmd = normalize(b)
        except cc.ControlError as e:
            return fail(e)
        if b.get("by"):
            cmd["by"] = str(b["by"])[:80]
        return await go(request, cmd, str(b.get("to") or "recent"))

    async def drive(request: Request, verb: str, b: dict[str, Any]) -> JSONResponse:
        audience, name = audience_of(request)
        return answer(await run_in_threadpool(driver, verb, b, name, audience, grants_of(request)))

    @r.get("/resolve")
    async def resolve_route(request: Request, name: str = "") -> JSONResponse:
        r = resolve(name)
        return JSONResponse(r, status_code=200 if r.get("ok") else cc.STATUS.get(str(r.get("code")), 500))

    @r.post("/open-by-name")
    async def open_by_name_route(request: Request) -> JSONResponse:
        b = await _body(request)
        audience, who = audience_of(request)
        r = await run_in_threadpool(open_by_name, str(b.get("name") or ""), str(b.get("by") or who)[:80], audience, grants_of(request), str(b.get("to") or "recent"), str(b.get("focus") or ""))
        return answer(r) if isinstance(r.get("policy"), dict) else JSONResponse(r, status_code=200 if r.get("ok") else cc.STATUS.get(str(r.get("code")), 500))

    @r.get("/driver/elements")
    async def driver_elements(request: Request, within: str = Query("", alias="in"), role: str = "", to: str = "recent") -> JSONResponse:
        return await drive(request, "elements", {"in": within or request.query_params.get("within", ""), "role": role, "to": to})

    @r.get("/ui/elements")
    async def ui_elements(request: Request, within: str = Query("", alias="in"), role: str = "", to: str = "recent") -> JSONResponse:
        return await drive(request, "elements", {"in": within, "role": role, "to": to})

    @r.post("/driver/{verb}")
    async def driver_route(request: Request, verb: str) -> JSONResponse:
        return await drive(request, verb, await _body(request))

    @r.post("/ui")
    async def ui_route(request: Request) -> JSONResponse:
        b = await _body(request)
        return await drive(request, str(b.get("verb") or ""), b)

    @r.get("/reach")
    async def reach_route(request: Request, only: str = "") -> JSONResponse:
        """The last reach walk against the ratchet baseline (counts, over / under, top findings)."""
        res = await run_in_threadpool(reach, False, only)
        return JSONResponse(res, status_code=200 if res.get("ok") or res.get("counts") else 503)

    @r.post("/reach")
    async def reach_run_route(request: Request) -> JSONResponse:
        """Walk the built console now ({only, limit, deep}), then compare with the baseline. Read-only: nothing is changed."""
        b = await _body(request)
        res = await run_in_threadpool(reach, True, str(b.get("only") or ""), int(b.get("limit") or 0), b.get("deep"))
        return JSONResponse(res, status_code=200 if res.get("ok") or res.get("counts") else 503)

    @r.get("/targets")
    async def targets_route(request: Request, under: str = "", kinds: str = "", source: str = "auto") -> JSONResponse:
        """source=inventory: the static list only; console: the open console's live list (503 when none); auto: live, else static."""
        audience, name = audience_of(request)
        return answer(await run_in_threadpool(targets, under, _kinds(kinds), source, name, audience, grants_of(request)))

    @r.get("/state")
    async def state(request: Request, address: str = "") -> JSONResponse:
        return await go(request, {"$axf": cc.FRAME, "verb": "state", **({"address": address} if address else {})})

    @r.post("/do")
    async def do(request: Request) -> JSONResponse:
        return await from_body(request, await _body(request))

    @r.get("/search")
    async def search_get(request: Request, q: str = "", kinds: str = "", limit: int = cc.SEARCH_DEFAULT_LIMIT) -> JSONResponse:
        return await from_body(request, {"verb": "search", "query": {"q": q, "kinds": _kinds(kinds), "limit": limit}})

    @r.post("/search")
    async def search_post(request: Request) -> JSONResponse:
        b = await _body(request)
        return await from_body(request, {**b, "verb": "search"})

    @r.post("/focus")
    async def focus(request: Request) -> JSONResponse:
        b = await _body(request)
        return await from_body(request, {**b, "verb": "focus"})

    @r.post("/scroll")
    async def scroll(request: Request) -> JSONResponse:
        b = await _body(request)
        return await from_body(request, {**b, "verb": "scroll"})

    @r.post("/voice")
    async def voice_route(request: Request) -> JSONResponse:
        """{text, to?}: a spoken phrase (AmberX) → the command it maps to, run, with `say` to speak back."""
        b = await _body(request)
        audience, name = audience_of(request)
        text = str(b.get("text") or "").strip()[:300]
        if not text:
            return fail(cc.ControlError("invalid", "voice needs text", field="text"))
        return answer(await run_in_threadpool(voice, text, str(b.get("by") or "voice")[:80], audience, grants_of(request), str(b.get("to") or "recent")))

    @r.get("/toolbars")
    async def toolbars_list(request: Request, view: str = "") -> JSONResponse:
        """Every page toolbar the open console shows (page-toolbar@1), with its buttons; view= narrows to one page. 503 when no console is open."""
        audience, name = audience_of(request)
        return answer(await run_in_threadpool(targets, f"view:{view}" if view else "", [cc.TOOLBAR_KIND], "console", name, audience, grants_of(request)))

    @r.get("/toolbars/{ref}")
    async def toolbar_get(request: Request, ref: str) -> JSONResponse:
        """One toolbar's state by settings id (gate.auto-lander): look, buttons with enabled / visible / pressed / badge / action / inMore."""
        try:
            address = cc.toolbar_address(ref)
        except cc.ControlError as e:
            return fail(e)
        return await go(request, {"$axf": cc.FRAME, "verb": "state", "address": address})

    @r.post("/toolbars/{ref}/press")
    async def toolbar_press(request: Request, ref: str) -> JSONResponse:
        """{button, value?, confirm?, reason?, to?}: press one button of the toolbar; a destructive button answers confirmation_required until confirm is set."""
        b = await _body(request)
        try:
            address = cc.toolbar_button_address(ref, str(b.get("button") or ""))
        except cc.ControlError as e:
            return fail(e)
        return await from_body(request, {**{k: v for k, v in b.items() if k not in ("button",)}, "verb": "press", "address": address})

    @r.get("/place")
    async def place_get(request: Request, to: str = "recent") -> JSONResponse:
        """The open console's place (read only): `state.saved` (view, tabs, selection, scroll kept for a reload),
        `state.loaded` (what this page load found saved), `state.now` (what is on screen) and `state.restoring`."""
        return await go(request, {"$axf": cc.FRAME, **cc.place_command()}, to)

    @r.post("/place/restore")
    async def place_restore(request: Request) -> JSONResponse:
        """{from?: loaded|saved, reason?, to?}: put the place back in the open console (view, tabs, selection, scroll).
        Default: the place the page loaded with, else the saved one. `unavailable` when there is none."""
        b = await _body(request)
        try:
            cmd = cc.place_command(True, b.get("from"))
        except cc.ControlError as e:
            return fail(e)
        return await from_body(request, {**{k: v for k, v in b.items() if k in ("reason", "to", "by")}, **cmd})

    @r.get("/plugins/{ref}/settings")
    async def plugin_settings(request: Request, ref: str, live: int = 0) -> JSONResponse:
        """One plugin's settings sub-tab, gear, on/off and settings; live=1 also asks the open console for the tab's state."""
        try:
            r = await run_in_threadpool(cc.plugin_settings_state, ref)
        except cc.ControlError as e:
            return fail(e)
        if live and r.get("tab"):
            audience, name = audience_of(request)
            r["live"] = await run_in_threadpool(guarded, {"$axf": cc.FRAME, "verb": "state", "address": r["tab"]["address"]}, name, audience, grants_of(request))
        return answer(r)

    @r.post("/plugins/{ref}/settings/open")
    async def plugin_settings_open(request: Request, ref: str) -> JSONResponse:
        """Open Settings → Plugins → <plugin> in the open console (the same as pressing its gear)."""
        try:
            st = await run_in_threadpool(cc.plugin_settings_state, ref)
        except cc.ControlError as e:
            return fail(e)
        if not st.get("tab"):
            return fail(cc.ControlError("not_found", f"{st.get('label')} has no settings sub-tab"))
        b = await _body(request)
        return await from_body(request, {**b, "verb": "open", "address": st["tab"]["address"]})

    @r.post("/plugins/{ref}/settings/set")
    async def plugin_settings_set(request: Request, ref: str) -> JSONResponse:
        """{key, value}: set one setting in a plugin's sub-tab (the `set` verb on its address, same guards)."""
        try:
            st = await run_in_threadpool(cc.plugin_settings_state, ref)
        except cc.ControlError as e:
            return fail(e)
        b = await _body(request)
        key = str(b.get("key") or "")
        spec = next((x for x in st.get("settings") or [] if key and (x.get("key") == key or x.get("address") == key)), None)
        if spec is None:
            return fail(cc.ControlError("not_found", f"{st.get('label')} has no setting {key or '(no key)'}", field="key", nearest=[x.get("key") for x in st.get("settings") or []][:8]))
        body = {k: v for k, v in b.items() if k not in ("key",)}
        return await from_body(request, {**body, "verb": "set", "address": spec["address"], "value": b.get("value")})

    @r.post("/plugins/{ref}/{op}")
    async def plugin(request: Request, ref: str, op: str) -> JSONResponse:
        if op not in ("enable", "disable"):
            return fail(cc.ControlError("invalid", "use /plugins/<id>/enable or /disable", field="op"))
        b = await _body(request)
        return await from_body(request, {**b, "verb": f"plugin.{op}", "address": ref, **({"options": {"force": True}} if b.get("force") else {})})

    return r
