"""Phone Connect service: what every surface calls (REST routes, capability axf.phone@1, MCP plugin commands, CLI, voice).

Pure of FastAPI: callers pass who is asking as an actor `{kind, who, via}`; only `person` actors (Brett's own signed-in
browser through the wall) may claim a pairing, revoke or forget a phone. Errors are wire errors (`engine.wire_error`).
"""
from __future__ import annotations

import time
import os
import re
import secrets
import uuid
from typing import Any
from urllib.parse import urlsplit

from . import engine as E
from . import store as S
from . import axhub_auth as A
from . import voice as V


class PhoneError(Exception):
    def __init__(self, err: dict[str, Any]):
        super().__init__(err.get("message", ""))
        self.err = err


def fail(code: str, message: str = "", detail: Any = None) -> None:
    raise PhoneError(E.wire_error(code, message, detail))


def rnd() -> float:
    return secrets.randbelow(1 << 53) / (1 << 53)


def origin() -> str:
    for k in ("AXF_PHONE_CONNECT_ORIGIN", "AXF_CONSOLE_PUBLIC_URL", "AXF_CONSOLE_URL", "AXF_PUBLIC_URL"):
        v = (os.environ.get(k) or "").strip().rstrip("/")
        if v.startswith("https://"):
            return v
    return "https://console.amberxai.com"


def now() -> str:
    return E.now_iso()


# ---- views (never the token hash)

def device_view(d: dict, at: str = "") -> dict[str, Any]:
    at = at or now()
    tok = d.get("token")
    return {**{k: v for k, v in d.items() if k != "token"},
            "token": {"prefix": tok.get("prefix"), "issuedAt": tok.get("issuedAt"), "rotatedAt": tok.get("rotatedAt")} if isinstance(tok, dict) else None,
            "online": E.is_online(d, at), "presence": E.presence(d, at), "signIn": A.view(d),
            "appLatest": app_release()["version"], "appOutdated": d.get("state") == "paired" and app_outdated(d)}


def pairing_view(p: dict | None, at: str = "") -> dict[str, Any] | None:
    if not p:
        return None
    at = at or now()
    left = max(0, int((E.ms(p["expiresAt"]) - E.ms(at)) / 1000)) if p.get("state") == "pending" else 0
    return {**p, "secondsLeft": left, "claimUrl": f"{origin()}/api/plugins/phone-connect/pair/confirm", "pairPage": f"{origin()}/?axf-open=view:settings/tab:settings.tabs=plugins/subtab:phone-connect"}


# ---- pairing

def current_pairing(at: str = "") -> dict | None:
    """The pending code, expired in place once past its 10 minutes."""
    at = at or now()
    p = S.pending_pairing()
    if p and E.pairing_expired(p, at):
        S.save_pairing(E.expire_pairing(p, at))
        S.log({"at": at, "op": "expire", "code": p["code"]})
        return None
    return p


def pair_start(by: dict, at: str = "") -> dict[str, Any]:
    """issue: a new code; issuing again cancels the old one. Anyone may issue, a session included."""
    at = at or now()
    with S.LOCK:
        old = current_pairing(at)
        if old:
            S.save_pairing(E.cancel_pairing(old, at))
        p = E.issue_pairing(at, by, rnd)
        v = E.validate_pairing(p)
        if not v["ok"]:
            fail("validation", E.rejection(v["errors"]))
        S.save_pairing(p)
    S.log({"at": at, "op": "issue", "code": p["code"], "by": by})
    return {"ok": True, "pairing": pairing_view(p, at)}


def pair_cancel(by: dict, at: str = "") -> dict[str, Any]:
    at = at or now()
    p = current_pairing(at)
    if not p:
        return {"ok": True, "cancelled": False}
    S.save_pairing(E.cancel_pairing(p, at))
    S.log({"at": at, "op": "cancel", "code": p["code"], "by": by})
    return {"ok": True, "cancelled": True}


def pair_confirm(hello: dict, person: dict | None, at: str = "") -> dict[str, Any]:
    """claim (personOnly). `person` comes from the request's wall sign-in, never from the body: a body claiming to be
    a person counts for nothing. Returns the device token exactly once; a phone that signs in through axHub
    (`device.signIn: "axhub"` in the claim) gets none, and none is made: its axHub sign-in is its proof (axhub_auth.py)."""
    at = at or now()
    hello = {**(hello if isinstance(hello, dict) else {}), "person": person}
    mode = S.sign_in()
    # the phone asks inside what it says about itself (`device.signIn`), the one part of a claim the route passes on
    by_hub = isinstance(hello.get("device"), dict) and hello["device"].get("signIn") == A.SCHEME
    if mode == A.SCHEME and not by_hub and isinstance(person, dict) and person.get("kind") == "person":
        # refused before the code is spent: this console makes no device keys any more
        raise PhoneError(A.sign_in_error("This console takes the axHub sign-in only and no longer hands out device keys: update the Phone Connect app, then pair again."))
    with S.LOCK:
        code = hello.get("code") if isinstance(hello.get("code"), str) else ""
        p = S.pairing(code) if E.is_code(code) else None
        existing = S.device(str((hello.get("device") or {}).get("deviceId") or "")) if isinstance(hello.get("device"), dict) else None
        r = E.claim_pairing(p, hello, at, rnd, existing)
        if not r["ok"]:
            S.log({"at": at, "op": "claim", "ok": False, "code": r["error"]["code"], "by": person})
            raise PhoneError(r["error"])
        if by_hub:
            r = {**r, "device": A.claimed(r["device"], person, at), "token": None}
        else:  # paired with a key (again): it no longer signs in through axHub
            r = {**r, "device": {k: v for k, v in r["device"].items() if k != "auth"}}
        S.save_pairing(r["pairing"])
        S.save_device(r["device"])
    S.log({"at": at, "op": "claim", "ok": True, "deviceId": r["device"]["deviceId"], "by": person, "signIn": A.SCHEME if by_hub else "key"})
    clear_rejection()
    retire_stale(at)
    _alert("pair", r["device"]["deviceId"], f"{r['device']['name']} is paired with the console", "info")
    return {"ok": True, "token": r["token"], "device": device_view(r["device"], at), "origin": origin(), "link": E.LINK, "hub": E.HUB,
            "signIn": A.policy(mode), "sites": sites()}


# ---- devices

def devices(at: str = "") -> list[dict[str, Any]]:
    at = at or now()
    return [device_view(d, at) for d in S.devices()]


def device_or_fail(device_id: str) -> dict:
    d = S.device(device_id)
    if not d:
        fail("not_found", f"no device {device_id}")
    return d  # type: ignore[return-value]


def revoke(device_id: str, by: dict, at: str = "") -> dict[str, Any]:
    at = at or now()
    with S.LOCK:
        d = device_or_fail(device_id)
        r = E.revoke_device(d, by, at)
        if not r["ok"]:
            raise PhoneError(r["error"])
        # the dead token's hash stays so its calls answer `revoked` (not `denied`) until the phone pairs again
        S.save_device({**r["device"], "revokedHash": (d.get("token") or {}).get("hash", "")})
        for c in S.commands(device_id, limit=1000):
            if c.get("status") in ("queued", "sent", "acked"):
                _finish(c, E.wire_error("revoked", f"{d['name']} was revoked; pair it again"), at)
    S.log({"at": at, "op": "revoke", "deviceId": device_id, "by": by})
    _alert("pair", device_id, f"{d['name']} was revoked: its token no longer works", "info")
    return {"ok": True, "device": device_view(r["device"], at)}


def forget(device_id: str, by: dict, at: str = "") -> dict[str, Any]:
    at = at or now()
    if not isinstance(by, dict) or by.get("kind") != "person":
        fail("denied", "only the owner forgets a phone (a person's confirm, never a session)")
    d = device_or_fail(device_id)
    if d.get("state") == "paired":
        revoke(device_id, by, at)
    S.forget_device(device_id)
    S.log({"at": at, "op": "forget", "deviceId": device_id, "by": by})
    return {"ok": True, "forgotten": device_id}


def set_device(device_id: str, patch: dict, by: dict, at: str = "") -> dict[str, Any]:
    """Owner settings of one phone: watch {on, ring} and urlPolicy {mode, allowlist}. A person only."""
    at = at or now()
    if not isinstance(by, dict) or by.get("kind") != "person":
        fail("denied", "a phone's settings are the owner's (a person's tap, never a session)")
    with S.LOCK:
        d = device_or_fail(device_id)
        nd = dict(d)
        if isinstance(patch.get("watch"), dict):
            nd["watch"] = {**d["watch"], **{k: v for k, v in patch["watch"].items() if k in ("on", "ring") and isinstance(v, bool)}}
        if isinstance(patch.get("urlPolicy"), dict):
            nd["urlPolicy"] = {**d["urlPolicy"], **{k: v for k, v in patch["urlPolicy"].items() if k in ("mode", "allowlist")}}
        nd["updatedAt"] = at
        v = E.validate_device(nd)
        if not v["ok"]:
            fail("validation", E.rejection(v["errors"]), {"fields": [e["field"] for e in v["errors"]]})
        S.save_device(nd)
    S.log({"at": at, "op": "settings", "deviceId": device_id, "by": by})
    return {"ok": True, "device": device_view(nd, at)}


def new_id() -> str:
    return str(uuid.uuid4())


# ---- hooks filled by later parts of this module (queue, alerts)

def _finish(c: dict, error: dict, at: str) -> dict:
    res = {"$axf": E.FRAMES["result"], "id": c["id"], "deviceId": c["deviceId"], "command": c["command"], "at": at, "stage": "done", "ok": False, "error": error}
    c = {**c, "status": "failed", "results": [*(c.get("results") or []), res], "updatedAt": at}
    S.save_command(c)
    _log_delivery(c, at, "failed", str(error.get("message") or error.get("code") or ""), code=str(error.get("code") or ""))
    return c


def _log_delivery(c: dict, at: str, outcome: str, why: str = "", **more: Any) -> None:
    """One journal line per send and per ending: outcome queued | held | delivered | failed, and why in plain words."""
    args = c.get("arguments") if isinstance(c.get("arguments"), dict) else {}
    S.log({"at": at, "op": "delivery", "outcome": outcome, "why": why[:300], "id": c.get("id", ""), "command": c.get("command", ""),
           "deviceId": c.get("deviceId", ""), "from": c.get("from"), **({"notifyId": args["notifyId"]} if args.get("notifyId") else {}), **more})


def _alert(kind: str, ref: str, text: str, severity: str = "info", body: str = "", link: str = "") -> None:
    """Into the console's alert hub (it asks axf.notify@1 first); source phone-connect, key phone-connect:<kind>:<ref>."""
    try:
        import console_context as cx
        a = {"source": "phone-connect", "key": f"phone-connect:{kind}:{ref}", "title": text[:160], "severity": severity}
        if body:
            a["body"] = body[:1000]
        if link:
            a["link"] = link[:500]
        cx.raise_alert(a)
    except Exception:  # noqa: BLE001 — an alert that can't be raised never stops the call
        pass


# ---- command queue (s8): send → queued → sent (the phone took it off `next`) → acked → done | failed

OPEN = ("queued", "sent", "acked")
KEEP_DAYS = 7  # finished commands are kept a week, then dropped by the sweep


def default_device() -> dict | None:
    """The phone a command goes to when none is named: the paired one seen last."""
    ps = sorted(S.paired(), key=lambda d: d.get("lastSeenAt") or "", reverse=True)
    return ps[0] if ps else None


STALE_DAYS = 7  # a pairing silent this long, with a newer pairing in use, is an old install: it is retired


def retire_stale(at: str = "") -> list[str]:
    """Archive the pairings a newer one replaced, so only the live phone is a target: every paired phone other than
    the one in use that was paired before it and has been silent for STALE_DAYS (or was never seen). Archived, not
    deleted: the record stays (state revoked, `archived` says when and why) and pairing that phone again brings it
    back. The phone in use is never touched, so with one pairing this does nothing."""
    at = at or now()
    out: list[str] = []
    with S.LOCK:
        live = default_device()
        if not live or not E.is_timestamp(live.get("lastSeenAt")):
            return out
        for d in S.paired():
            if d["deviceId"] == live["deviceId"] or (d.get("pairedAt") or "") >= (live.get("pairedAt") or ""):
                continue
            seen_at = d.get("lastSeenAt") or ""
            silent_s = (E.ms(at) - E.ms(seen_at)) / 1000 if E.is_timestamp(seen_at) else float("inf")
            if silent_s < STALE_DAYS * 86400:
                continue
            why = (f"last seen {E.ago(seen_at, at)}" if E.is_timestamp(seen_at) else "never seen") + f"; {live['name']} ({live['deviceId']}) paired after it and is the phone in use"
            S.archive_device(d, why, {"kind": "service", "who": "phone-connect", "via": "console"}, at)
            for c in S.commands(d["deviceId"], limit=1000, open_only=True):
                _finish(c, E.wire_error("revoked", f"{d['name']} was retired ({why}); pair it again to use it"), at)
            S.log({"at": at, "op": "archive", "deviceId": d["deviceId"], "why": why, "keptLive": live["deviceId"]})
            out.append(d["deviceId"])
    return out


HOLD_TTL_S = E.LIMITS["ttlMax"]  # how long an alert waits for a phone that is not polling right now
HOLD_MAX = 20  # held alerts per phone; past it the oldest gives way (a phone back after a day gets the latest, not a flood)


def send(command: str, arguments: dict | None, by: dict, device_id: str = "", approval_id: str = "", correlation_id: str = "",
         ttl: Any = None, at: str = "", hold: bool = False, overlay_only: bool = False) -> dict[str, Any]:
    """Queue one command for a phone after every dispatch check (PHONE-CONNECT.md → Dispatch). Never carries a decision.

    `hold` (the alert hub's pushes): a paired phone that is only not polling right now is not a refusal. The command
    waits up to HOLD_TTL_S and goes out on the phone's next check-in. Refusing it lost every alert raised while the
    phone's link was idle (Dec 10–19 2026: about 250 alerts answered `offline` and were never sent again).

    `overlay_only` (a `notify`): no system notification, only its pop-up in the phone's overlay (popup@1). A direct
    notification whose type has Phone push off but the Console pop-up or Web push / ntfy channel on takes this path by
    itself: every notification type reaches Brett through the one overlay, not the old console-only pop-up."""
    at = at or now()
    d = S.device(device_id) if device_id else default_device()
    by = by if isinstance(by, dict) and by.get("kind") in E.FROM_KINDS else {"kind": "session", "who": "unknown", "via": "console"}

    def refuse(err: dict, **more: Any) -> None:
        S.log({"at": at, "op": "command", "ok": False, "outcome": "failed", "why": str(err.get("message") or "")[:300], "command": str(command)[:60],
               "deviceId": (d or {}).get("deviceId", device_id), "code": err["code"], "from": by, **more})
        raise PhoneError(err)

    if device_id and not d:
        refuse(E.wire_error("not_found", f"no device {device_id}"))
    if not d:
        refuse(E.wire_error("unpaired", "no phone is paired: open Settings → Plugins → Phone Connect for a code"))
    if command in ("notify", "open_url") and isinstance(arguments, dict) and isinstance(arguments.get("url"), str):
        from . import popups  # a link to one of the hub's pages (an approvalUrl) opens the same page in the console
        arguments = {**arguments, "url": popups.console_link(arguments["url"])}
    m = E.make_command(command=command, arguments=arguments or {}, deviceId=d["deviceId"], from_=by, id=new_id(), at=at,
                       approvalId=approval_id or "", correlationId=(correlation_id or "")[:160], ttl=ttl)
    if not m["ok"]:
        refuse(m["error"])
    c = m["command"]
    note = {"notifyId": c["arguments"]["notifyId"]} if c["command"] == "notify" else {}
    if not S.feature_on(c["command"]):
        refuse(E.wire_error("denied", f"{S.FEATURES[S.FEATURE_OF[c['command']]]['label']} is switched off in Settings → Plugins → Phone Connect"), **note)
    if c["command"] == "notify" and not (by.get("kind") == "service" and by.get("who") == "alerts"):
        # every notification asks axf.notify@1 first (the alert hub already did for its own pushes)
        gate = _notify_gate()
        nid = c["arguments"]["notifyId"]
        if gate is not None and not gate.allowed(nid, "amberx"):
            if str(correlation_id or "").startswith("popup:") or not any(gate.allowed(nid, ch) for ch in OVERLAY_ALSO):
                refuse(E.wire_error("denied", f"{nid} is switched off for the phone in Settings → Plugins → Notifications"), **note)
            overlay_only = True  # Phone push off, the console pop-up or ntfy on: the overlay is where it shows
    e = E.dispatch_errors(c, d, at, origin=origin())
    held = ""
    if e and hold and e["code"] == "offline":
        held, e = e["message"], None
        c = {**c, "ttl": HOLD_TTL_S}
    if e:
        refuse(e, **note)
    rec = {**c, "status": "queued", "results": [], "updatedAt": at, **({"held": True} if held else {}), **({"deprecated": m["deprecated"]} if m["deprecated"] else {})}
    if c["command"] == "notify" and overlay_only:
        return _overlay_only(rec, by, d, note, hold, held, at)
    with S.LOCK:
        if held:
            waiting = sorted((x for x in S.commands(d["deviceId"], limit=1000, open_only=True) if x.get("held") and x.get("status") == "queued"), key=lambda x: x["at"])
            for x in waiting[: max(0, len(waiting) - HOLD_MAX + 1)]:
                _finish(x, E.wire_error("timeout", f"dropped while the phone was away: more than {HOLD_MAX} newer alerts were waiting for it"), at)
        S.save_command(rec)
    S.log({"at": at, "op": "command", "ok": True, "outcome": "held" if held else "queued", "id": c["id"], "command": c["command"], "deviceId": d["deviceId"], "from": by, **note,
           **({"why": f"{held} It goes out when the phone checks in (kept {HOLD_TTL_S // 60} min)."[:300]} if held else {})})
    if c["command"] == "notify":
        from . import popups  # popup@1: every notification also pops in the phone's overlay, under the Notifications panel
        popups.for_notify(rec, hold=hold, at=at)  # never raises; the notification above is already queued
    return {"ok": True, "id": c["id"], "command": command_view(rec), **({"held": True, "message": held} if held else {}), **({"deprecated": m["deprecated"]} if m["deprecated"] else {})}


# the Notifications panel's channels, besides Phone push, that still reach Brett through the phone's overlay
# (popups.OVERLAY_CHANNELS without Phone push: the console's own pop-up and web push / ntfy)
OVERLAY_ALSO = ("popup", "webpush")


def _overlay_only(rec: dict, by: dict, d: dict, note: dict, hold: bool, held: str, at: str) -> dict[str, Any]:
    """A `notify` that shows only as its pop-up in the phone's overlay: the notification itself is never queued, its
    pop-up's overlay command is what the caller gets back (id, command). Refused, logged, when it can't pop."""
    from . import popups
    p = popups.for_notify(rec, hold=hold, at=at)
    pop = p.get("popup") or {}
    if p.get("bell"):  # the console is open: it is in the bell, nothing goes to the phone
        S.log({"at": at, "op": "command", "ok": True, "outcome": "bell", "id": rec["id"], "command": "notify", "deviceId": d["deviceId"], "from": by, **note, "why": p.get("why", "")})
        return {"ok": True, "id": "", "overlayOnly": True, "bell": True, "popupId": "", "message": p.get("why", "")}
    cid = (pop.get("delivery") or {}).get("commandId") or ""
    oc = S.command(cid) if cid else None
    if not oc:
        err = E.wire_error("denied", f"{rec['arguments']['notifyId']} could not pop in the phone's overlay: {p.get('why') or 'no overlay'}"[:300])
        S.log({"at": at, "op": "command", "ok": False, "outcome": "failed", "why": err["message"], "command": "notify", "deviceId": d["deviceId"], "code": err["code"], "from": by, **note})
        raise PhoneError(err)
    S.log({"at": at, "op": "command", "ok": True, "outcome": "overlay", "id": oc["id"], "command": "notify", "deviceId": d["deviceId"], "from": by, **note,
           "why": "shown in the phone's overlay only (Phone push is off for this type, another of its channels is on)"})
    return {"ok": True, "id": oc["id"], "command": command_view(oc), "overlayOnly": True, "popupId": pop.get("id", ""),
            **({"held": True, "message": held} if held else {})}


def command_view(c: dict) -> dict[str, Any]:
    results = c.get("results") or []
    last = results[-1] if results else None
    v = {**c, "result": last if last and last.get("stage") == "done" else None, "ack": next((r for r in results if r.get("stage") == "ack"), None)}
    if c.get("command") == "open_url":
        # what really happened, the same words on every surface (REST, MCP, `axf phone command`, voice)
        v["opened"] = opened_how(v)
    return v


def sweep(at: str = "") -> int:
    """Time out what the phone never took or never answered: no ack in HUB.ackSeconds, no result within the ttl."""
    at = at or now()
    n = 0
    for c in S.commands(limit=100000):  # every command: the oldest are the ones to drop
        t = E.ms(at)
        if c.get("status") not in OPEN:
            if t - E.ms(c.get("updatedAt") or c["at"]) > KEEP_DAYS * 86400_000:
                S.drop_command(c["id"])
            continue
        if c["status"] == "queued" and t > E.ms(c["at"]) + c["ttl"] * 1000:
            why = f"the phone did not collect {c['command']} within its ttl ({c['ttl']} s)"
        elif c["status"] == "sent" and t > E.ms(c.get("sentAt") or c["at"]) + E.HUB["ackSeconds"] * 1000:
            why = f"the phone did not acknowledge {c['command']} within {E.HUB['ackSeconds']} s"
        elif c["status"] == "acked" and t > E.ms(c["at"]) + (c["ttl"] + E.HUB["ackSeconds"]) * 1000:
            why = f"no answer to {c['command']} within its ttl ({c['ttl']} s)"
        else:
            continue
        _finish(c, E.wire_error("timeout", why), at)
        n += 1
    if n:
        S.log({"at": at, "op": "sweep", "timedOut": n})
    return n


def command(cid: str) -> dict[str, Any]:
    sweep()
    c = S.command(cid)
    if not c:
        fail("not_found", f"no command {cid}")
    return {"ok": True, "command": command_view(c)}  # type: ignore[arg-type]


def commands(device_id: str = "", limit: int = 50) -> dict[str, Any]:
    sweep()
    return {"ok": True, "commands": [command_view(c) for c in S.commands(device_id, limit)]}


# ---- the phone's side of the link (device token; PHONE-CONNECT.md → The link)

REJECTED_KEEP_S = 7 * 86400  # a refused token older than this no longer reads as "disconnected"
REPAIR = {"reason": "pair"}  # machine-readable on every refused token: the phone stops retrying and asks to re-pair


def device_for(token: str, at: str = "") -> dict:
    """`device_by_token` for the phone's own routes: a refused token is recorded (status → link "disconnected", one
    banner alert, the systems check) and answered with `detail.reason: "pair"` so the phone stops retrying with it.
    A bearer that is an axHub sign-in (`axs_<deviceId>.<session>`) is checked with axHub instead (axhub_auth.py):
    no key exists for that phone, and a sign-in axHub does not take answers `detail.reason: "signin"`."""
    if A.is_bearer(token):
        return device_for_signin(token, at)
    if S.sign_in() == A.SCHEME and E.is_token(token):
        raise PhoneError(A.sign_in_error("This console takes the axHub sign-in only; device keys are switched off. Update the Phone Connect app and sign in through axHub."))
    try:
        return device_by_token(token)
    except PhoneError as e:
        if e.err.get("code") in E.LINK["rejectedCodes"]:
            if E.is_token(token):  # only a real device key counts as a phone; anything else is just a wrong caller
                note_rejection(token, e.err["code"], at)
            raise PhoneError({**e.err, "detail": {**(e.err.get("detail") or {}), **REPAIR}}) from None
        raise


_signed_in: dict[str, str] = {}  # deviceId → the axHub session its link is using right now (memory only, never stored)


def device_for_signin(token: str, at: str = "") -> dict:
    """The phone an axHub sign-in bearer speaks for, once axHub said yes to it (asked at most once a minute)."""
    got = A.parse(token)
    if not got:
        raise PhoneError(A.sign_in_error("That is not an axHub sign-in for a phone (axs_<deviceId>.<session>)."))
    device_id, session = got
    d = S.device(device_id)
    e = A.check(d, session)
    if e:
        _signed_in.pop(device_id, None)
        if e["code"] == "denied":
            S.log({"at": at or now(), "op": "signin-refused", "deviceId": device_id, "why": e["message"][:160]})
        raise PhoneError(e)
    _signed_in[device_id] = session
    return d  # type: ignore[return-value]


def still_signed_in(d: dict) -> None:
    """A link that stays open (the socket, a long poll) is asked again as it goes: signing out on axHub ends it."""
    if not A.signed(d):
        return
    session = _signed_in.get(d["deviceId"], "")
    e = A.check(S.device(d["deviceId"]), session) if session else A.sign_in_error("Sign in to axHub again.")
    if e and e["code"] != "unavailable":  # a hub that can't be reached for a moment ends nothing
        _signed_in.pop(d["deviceId"], None)
        raise PhoneError(e)


def note_rejection(token: str, code: str, at: str = "") -> dict[str, Any]:
    """One refused device token: when, how often, why, its prefix (never the token) and the phone it once belonged to."""
    at = at or now()
    prefix = token[: E.HUB["tokenPrefixChars"]]
    h = E.sha256hex(token)
    was = next((d for d in S.devices() if d.get("revokedHash") == h), None)
    with S.LOCK:
        old = S.link().get("rejected") or {}
        fresh = not old or old.get("prefix") != prefix
        rec = {"at": at, "first": at if fresh else old.get("first") or at, "count": 1 if fresh else int(old.get("count") or 0) + 1,
               "code": code, "prefix": prefix, "deviceId": (was or {}).get("deviceId", ""), "name": (was or {}).get("name", "")}
        S.save_link({"rejected": rec})
    if fresh:
        S.log({"at": at, "op": "rejected", "code": code, "prefix": prefix, "deviceId": rec["deviceId"]})
        _alert("rejected", prefix, f"{rec['name'] or 'A phone'} is trying to connect with an old key: re-pair it in Settings → Plugins → Phone Connect", "warning")
    return rec


def clear_rejection() -> None:
    """A phone greeted or paired again: the refused key is history, and its banner alert goes."""
    rej = S.link().get("rejected")
    if not rej:
        return
    S.save_link({})
    try:
        import console_context as cx
        cx.resolve_alerts([f"phone-connect:rejected:{rej.get('prefix', '')}"])
    except Exception:  # noqa: BLE001 — an alert that can't be resolved never stops the call
        pass


def link_state(d: dict | None, at: str = "") -> dict[str, Any]:
    """The link in one word for every surface: connected · offline · disconnected (a refused token after the phone was
    last seen: it will not come back by itself, re-pair) · not-paired."""
    at = at or now()
    rej = S.link().get("rejected") or None
    if rej and (E.ms(at) - E.ms(rej["at"])) / 1000 > REJECTED_KEEP_S:
        rej = None
    if d and E.is_online(d, at):
        return {"state": "connected", "message": f"{d['name']} is connected.", "rejected": None, "repair": ""}
    seen_at = (d or {}).get("lastSeenAt") or ""
    if rej and (not E.is_timestamp(seen_at) or E.ms(rej["at"]) > E.ms(seen_at)):
        who = rej.get("name") or (d or {}).get("name") or "The phone"
        return {"state": "disconnected", "message": f"Disconnected: {who} used a key the console no longer accepts. Tap to re-pair.", "rejected": rej, "repair": PAIR_ADDRESS}
    if d:
        return {"state": "offline", "message": f"{d['name']} is {E.presence(d, at)}.", "rejected": None, "repair": ""}
    return {"state": "not-paired", "message": "No phone is paired. Tap to pair.", "rejected": None, "repair": PAIR_ADDRESS}


def device_by_token(token: str) -> dict:
    """The phone a device token belongs to: `revoked`, `unpaired` or `denied` otherwise (never says which phone)."""
    if not E.is_token(token):
        fail("denied", "bad device token")
    h = E.sha256hex(token)
    last: dict | None = None
    for d in S.devices():
        if isinstance(d.get("token"), dict) and d["token"].get("hash") == h:
            e = E.verify_token(d, token)
            if e:
                raise PhoneError(e)
            return d
        if d.get("revokedHash") == h:
            last = d
    if last:
        raise PhoneError(E.wire_error("revoked", f"{last['name']} was retired (an old pairing); pair it again" if last.get("archived") else f"{last['name']} was revoked; pair it again"))
    raise PhoneError(E.wire_error("denied", "bad device token"))


def hello(d: dict, body: dict, at: str = "") -> dict[str, Any]:
    at = at or now()
    e = None if A.signed(d) else E.hello_errors(d)  # a phone signed in through axHub has no key, by design
    if e:
        raise PhoneError(e)
    info = body.get("device") if isinstance(body.get("device"), dict) else {}
    nd = E.seen(d, at, info.get("capabilityState"))
    if isinstance(info.get("capabilities"), list):
        caps = [c for c in dict.fromkeys(info["capabilities"]) if c in E.CAPABILITIES]
        nd["capabilities"] = caps
    if isinstance(info.get("appVersion"), str):
        nd["appVersion"] = info["appVersion"][:40]
    if nd.get("app") == "amberx-droid":
        nd["app"] = "phone-connect-droid"
    S.save_device(nd)
    _resolve_offline(nd)
    clear_rejection()
    retire_stale(at)
    offer_update(nd, at)
    return {"ok": True, "deviceId": nd["deviceId"], "watch": nd["watch"], "urlPolicy": nd["urlPolicy"], "features": S.settings()["features"],
            "rotate": bool(nd.get("rotateRequested")) and not A.signed(nd), "hub": E.HUB, "link": E.LINK,
            # 2.0: how this phone signs in and what it keeps (nothing), and every site it is connected to
            "signIn": {**A.policy(S.sign_in()), "as": A.view(nd)}, "sites": sites(),
            "voice": {k: v for k, v in V.summary().items() if k != "list"}}  # what can be said: how many, where, a few to try


# The phone's long poll asks for its next call every second. Marking the phone seen (a file write) and sweeping every
# command for timeouts are paced: lastSeenAt only has to stay inside HUB.onlineSeconds, a timeout is seconds-coarse.
SEEN_EVERY_S = 10
SWEEP_EVERY_S = 5
_paced: dict[str, dict[str, float]] = {}


def next_call(d: dict, at: str = "") -> dict[str, Any] | None:
    """The oldest queued command for this phone as an AXPP call (status → sent), or None. Touches lastSeenAt."""
    timed = bool(at)  # a caller that names the time (tests, replays) gets every step; the live poll is paced
    at = at or now()
    still_signed_in(d)
    with S.LOCK:
        tick = time.monotonic()
        last = _paced.setdefault(d["deviceId"], {"seen": 0.0, "sweep": 0.0})
        if timed or tick - last["seen"] >= SEEN_EVERY_S:
            last["seen"] = tick
            S.save_device(E.seen(S.device(d["deviceId"]) or d, at))
        if timed or tick - last["sweep"] >= SWEEP_EVERY_S:
            last["sweep"] = tick
            sweep(at)
        for c in sorted(S.commands(d["deviceId"], limit=200, open_only=True), key=lambda c: c["at"]):
            if c.get("status") == "queued":
                S.save_command({**c, "status": "sent", "sentAt": at, "updatedAt": at})
                return E.to_wire(c)
    return None


def _merge_state(d: dict, state: Any, at: str) -> None:
    if isinstance(state, dict):
        S.save_device(E.seen(S.device(d["deviceId"]) or d, at, state))


def take_reply(d: dict, msg: dict, at: str = "") -> dict[str, Any]:
    """ack / result / error from the phone → phone-result@1 on the command. A decision is checked personOnly here."""
    at = at or now()
    cid = msg.get("correlationId") if isinstance(msg, dict) else None
    c = S.command(cid) if isinstance(cid, str) else None
    if not c or c.get("deviceId") != d["deviceId"]:
        fail("not_found", f"no command {cid} for this phone")
    if c.get("status") in ("done", "failed"):
        return {"ok": True, "already": c["status"]}
    r = E.from_wire(msg, c, at)
    v = E.validate_result(r)
    if not v["ok"]:
        fail("validation", E.rejection(v["errors"]))
    de = E.decision_errors(r, c, {"kind": "device"})
    if de:
        S.log({"at": at, "op": "decision", "ok": False, "id": c["id"], "code": de["code"]})
        raise PhoneError(de)
    if r["stage"] == "ack":
        c = {**c, "status": "acked", "results": [*(c.get("results") or []), r], "updatedAt": at}
    else:
        c = {**c, "status": "done" if r["ok"] else "failed", "results": [*(c.get("results") or []), r], "updatedAt": at}
        _merge_state(d, r.get("state"), at)
        if not r["ok"]:
            _alert("failed", c["id"], f"Phone: {c['command']} failed: {r['error']['message']}"[:160], "warning")
    S.save_command(c)
    S.log({"at": at, "op": r["stage"], "id": c["id"], "command": c["command"], "ok": r["ok"]})
    if r["stage"] == "done":
        waited = max(0, int((E.ms(at) - E.ms(c["at"])) / 1000))
        _log_delivery(c, at, "delivered" if r["ok"] else "failed", "" if r["ok"] else str((r.get("error") or {}).get("message") or "the phone answered with an error"),
                      waitedS=waited, **({"held": True} if c.get("held") else {}), **({} if r["ok"] else {"code": str((r.get("error") or {}).get("code") or "")}))
    out: dict[str, Any] = {"ok": True, "status": c["status"]}
    if r["stage"] == "done" and r["ok"] and c["command"] == "approval" and isinstance(r.get("data"), dict) and "decision" in r["data"]:
        out["relay"] = relay_decision(c, r, at)
    if r["stage"] == "done":
        from . import popups  # popup@1: a pop-up's command finished (its answer, or why it never showed)
        try:
            popups.from_phone(c, r, out.get("relay"), at)
        except Exception:  # noqa: BLE001 — recording the pop-up never undoes the phone's reply
            pass
    return out


def rotate(d: dict, token: str, at: str = "") -> dict[str, Any]:
    at = at or now()
    if A.signed(d):
        fail("invalid", "this phone signs in through axHub: it has no device key to rotate")
    r = E.rotate_token(d, token, at, rnd)
    if not r["ok"]:
        raise PhoneError(r["error"])
    nd = {k: v for k, v in r["device"].items() if k != "rotateRequested"}
    S.save_device(nd)
    S.log({"at": at, "op": "rotate", "deviceId": d["deviceId"]})
    return {"ok": True, "token": r["token"]}


def relay_decision(c: dict, r: dict, at: str) -> dict[str, Any]:
    """Brett tapped approve / deny / shelve on the phone (personOnly already checked by the engine): hand it to the
    approvals relay (approvals-relay@1, the approvals banner), which decides with the console's owner sign-in."""
    relay = _relay()
    d = S.device(c["deviceId"]) or {}
    owner = (d.get("owner") or {}).get("who", "") if isinstance(d.get("owner"), dict) else ""
    tap = {"kind": "phone-tap", "auth": "device", "by": r["by"], "deviceId": c["deviceId"], "owner": owner,
           "approvalId": c["arguments"]["approvalId"], "prompt": c["arguments"].get("kind", "approval"), "decision": r["data"]["decision"],
           **({"rev": c["arguments"]["rev"]} if isinstance(c["arguments"].get("rev"), int) else {})}
    if relay is None:
        out = {"ok": False, "code": "unavailable", "message": "The approvals banner is off, so the console can't pass your tap on. Open the approval on axHub."}
    else:
        try:
            out = relay.decide_from_phone_tap(tap)
        except Exception as e:  # noqa: BLE001
            out = {"ok": False, "code": "unexpected", "message": f"The relay failed ({type(e).__name__}). Nothing was decided."}
    S.log({"at": at, "op": "decision", "id": c["id"], "approvalId": tap["approvalId"], "decision": tap["decision"], "ok": bool(out.get("ok")), "code": out.get("code", "")})
    return out


def _notify_gate() -> Any:
    import plugin_services
    return plugin_services.get("axf.notify@1")


def hub_base() -> str:
    """The hub the console's wall signs in with (https only), where an approval's own page is."""
    hub = (os.environ.get("AXF_WALL_HUB") or "https://axhub.amberxai.com").strip().rstrip("/")
    return hub if hub.startswith("https://") else "https://axhub.amberxai.com"


def _relay() -> Any:
    import plugin_services
    return plugin_services.get("approvals-relay@1")


def _resolve_offline(d: dict) -> None:
    try:
        import console_context as cx
        cx.resolve_alerts([f"phone-connect:offline:{d['deviceId']}"])
    except Exception:  # noqa: BLE001
        pass


def voice_in(d: dict, text: Any, at: str = "", front: Any = "") -> dict[str, Any]:
    """A phrase Brett spoke on the phone (an Android voice intent). A command the shell or one of its apps registered
    (voice.py, through axf.phone@1 `register_commands`) runs here and now; anything else goes to the open console,
    which runs it as phone.voice:<phrase> (console-commands@1, owner audience), so every console command stays
    reachable too. Never a decision: approve / deny are not voice commands and not console actions."""
    at = at or now()
    if not S.feature_on("voice"):
        fail("denied", "Voice is switched off in Settings → Plugins → Phone Connect")
    t = str(text or "").strip()[: E.LIMITS["text"]]
    if not t:
        fail("validation", "say something first")
    who = (d.get("owner") or {}).get("who", "phone") if isinstance(d.get("owner"), dict) else "phone"
    v = voice_run(t, by={"kind": "service", "who": f"phone:{who}"[:160], "via": "voice"}, device=d, front=front)
    if v is not None:
        S.log({"at": at, "op": "voice-in", "deviceId": d["deviceId"], "ok": bool(v.get("ok")), "handled": "command",
               "command": (v.get("command") or {}).get("id", ""), "site": (v.get("command") or {}).get("site", "")})
        return {"ok": True, "sent": t, "handled": "command", "say": v.get("say", ""), "voice": v}
    import plugin_services
    cc = plugin_services.get("console-commands@1")
    if cc is None:
        fail("unavailable", "The console commands plugin is off, so the phrase can't reach the console.")
    r = cc.run({"op": "act", "target": "console.actions", "path": "phone.voice", "action": "run", "input": {"args": [t]}, "by": f"phone:{who}"}, by=f"phone:{who}")
    S.log({"at": at, "op": "voice-in", "deviceId": d["deviceId"], "ok": bool(r.get("ok", True)), "handled": "console"})
    return {"ok": True, "sent": t, "handled": "console", "console": {k: r.get(k) for k in ("ok", "status", "message") if k in r}}


# ---- voice control (Phone Connect 2.0): the commands the shell and its apps registered, run by a spoken phrase

def _voice_open(by: dict, device_id: str = "") -> Any:
    """How a registered command with `open` runs: the phone opens that site at the address (the site must have said
    where it lives through `register_site`; one that did not answers not available and nothing is sent)."""
    def open_there(site: str, address: str) -> dict[str, Any]:
        base = site_origin(site)
        if not base:
            return {"ok": False, "available": False, "message": f"{site[:40]} is not available: it has not said where it lives (register_site)"}
        from urllib.parse import quote
        url = f"{base}/?axf-open={quote(address[:500], safe=':/=.,_-')}"
        try:
            r = send("open_url", {"url": url}, by, device_id)
        except PhoneError as e:
            return {"ok": False, "code": e.err["code"], "message": e.err["message"]}
        return {"ok": True, "id": r["id"], "url": url}
    return open_there


def voice_run(text: Any, by: dict | None = None, device: dict | None = None, front: Any = "") -> dict[str, Any] | None:
    """Run a spoken phrase against the registered commands (voice.py). None = nothing registered fits. A line worth
    hearing (a question back, a result, a refusal) is also said on the phone when its voice is on; a page that opened
    is its own answer."""
    by = by or {"kind": "service", "who": "voice", "via": "voice"}
    did = (device or {}).get("deviceId", "")
    v = V.run(text, by=str(by.get("who") or "phone"), opener=_voice_open(by, did), who=did or str(by.get("who") or "phone"), front=front)
    opened = bool(v and v.get("ok") and (v.get("result") or {}).get("url"))
    if v and v.get("say") and device and not opened and "voice@1" in (device.get("capabilities") or []):
        try:
            v["said"] = send("voice", {"mode": "say", "text": v["say"][: E.LIMITS["text"]]}, {"kind": "service", "who": "voice", "via": "voice"}, did)["id"]
        except PhoneError:
            pass  # the answer still goes back on the phone's own request
    return v


def register_commands(site: Any, commands: Any, run: Any = None, title: Any = "", by: Any = "") -> dict[str, Any]:
    """The shell or an app hands over its commands for voice (voice.py says what a command is). Its title defaults to
    the one it registered its site under."""
    try:
        return V.register(site, commands, run, title or (_sites.get(str(site or "").strip()) or {}).get("title", ""), by)
    except V.VoiceError as e:
        fail(e.code, e.message, e.detail)
        raise  # unreachable: fail raises


def unregister_commands(site: Any) -> dict[str, Any]:
    return V.unregister(site)


# ---- status (what every surface reads)

# ---- the console's axHub owner sign-in (what the approvals relay reads the hub with)
#
# The approvals watcher reads what waits on axHub through the relay (approvals-relay@1), and the relay signs in to the
# hub as an owner account it takes from the console's environment. With none set the watcher saw nothing, so no
# approval ever reached the phone (Dec 20 2026: `no_credential` on every pass). Brett sets it here, in Settings →
# Plugins → Phone Connect, with his own tap: it goes into the console's credential store (server/credentials.py:
# secrets.env, 0600, loaded into the environment at start and on save), never into plugin data, a log, a reply or chat.

HUB_USER_KEY = "AXF_HUB_RELAY_USER"
HUB_PASSWORD_KEY = "AXF_HUB_RELAY_PASSWORD"
HUB_USER_MAX = 80
HUB_PASSWORD_MAX = 256
# answers of a try that mean the sign-in itself is wrong (never saved); anything else is the hub or the network
HUB_REFUSED = ("owner_refused", "owner_password", "not_admin")
SIGNIN_WHERE = "Settings → Plugins → Phone Connect → Features"


def _cred_store() -> Any:
    try:
        import credentials  # core console module
        return credentials.STORE
    except Exception:  # noqa: BLE001 — outside the console there is no credential store
        return None


def hub_signin() -> dict[str, Any]:
    """Is the console's axHub owner sign-in set, as whom, and from where (never the password)."""
    user = (os.environ.get(HUB_USER_KEY) or "").strip()
    on = bool(user and os.environ.get(HUB_PASSWORD_KEY))
    store = _cred_store()
    saved = store.read() if store is not None else {}
    here = bool(saved.get(HUB_USER_KEY) and saved.get(HUB_PASSWORD_KEY))
    return {"set": on, "user": user if on else "", "source": ("settings" if here else "env") if on else "", "canSave": store is not None}


def _try_hub_signin(who: str) -> dict[str, Any]:
    """Read what waits on axHub once with the sign-in now in place: {ok, code, message} (ok None = could not be tried)."""
    relay = _relay()
    if relay is None or not hasattr(relay, "pending"):
        return {"ok": None, "code": "unavailable", "message": "The approvals banner plugin is off, so the sign-in could not be tried."}
    d = default_device()
    owner = (d.get("owner") or {}).get("who", "") if d and isinstance(d.get("owner"), dict) else ""
    try:
        r = relay.pending(owner or who)
    except Exception as e:  # noqa: BLE001
        return {"ok": None, "code": "unexpected", "message": f"The approvals relay failed ({type(e).__name__})."}
    if r.get("ok"):
        return {"ok": True, "code": "", "message": f"axHub took the sign-in: {len(r.get('items') or [])} waiting right now."}
    return {"ok": False if r.get("code") in HUB_REFUSED else None, "code": str(r.get("code") or "unexpected"), "message": str(r.get("message") or "axHub could not be read.")[:300]}


def set_hub_signin(patch: Any, by: dict, at: str = "") -> dict[str, Any]:
    """Save ({user, password}) or remove ({clear: true}) the console's axHub owner sign-in. personOnly: Brett's own
    signed-in browser; the console token, a session or an agent is refused. A sign-in the hub refuses is not saved."""
    at = at or now()
    if not isinstance(by, dict) or by.get("kind") != "person":
        fail("denied", f"the console's axHub sign-in is set only by Brett's own tap in {SIGNIN_WHERE} (never a session, never in chat)")
    store = _cred_store()
    if store is None:
        fail("unavailable", "this console has no credential store, so the sign-in can't be saved here")
    patch = patch if isinstance(patch, dict) else {}
    who = str(by.get("who") or "")[:160]
    with S.LOCK:
        saved = store.read()
        before = {k: (saved.get(k), os.environ.get(k)) for k in (HUB_USER_KEY, HUB_PASSWORD_KEY)}
        if patch.get("clear") is True:
            if hub_signin()["source"] == "env":
                fail("denied", "this sign-in comes from the console's own env file (the installer), not from settings: remove it there")
            for k in before:
                store.clear(k)
            S.log({"at": at, "op": "hub-signin", "set": False, "by": by})
            return {**hub_signin(), "message": "The console's axHub sign-in was removed. New approvals no longer reach the phone."}
        user, password = patch.get("user"), patch.get("password")
        if not isinstance(user, str) or not (0 < len(user.strip()) <= HUB_USER_MAX) or any(c.isspace() or ord(c) < 32 for c in user.strip()):
            fail("validation", f"user is the axHub account's name (up to {HUB_USER_MAX} characters, no spaces)")
        if not isinstance(password, str) or not (0 < len(password) <= HUB_PASSWORD_MAX) or password != password.strip() or any(ord(c) < 32 for c in password):
            fail("validation", f"password is that account's password (up to {HUB_PASSWORD_MAX} characters, no line breaks, no space at either end)")
        store.set(HUB_USER_KEY, user.strip())
        store.set(HUB_PASSWORD_KEY, password)
        tried = _try_hub_signin(who)
        if tried["ok"] is False:
            for k, (was_saved, was_env) in before.items():  # back to exactly what was there
                if was_saved:
                    store.set(k, was_saved)
                else:
                    store.clear(k)
                if was_env and not was_saved:
                    os.environ[k] = was_env
            S.log({"at": at, "op": "hub-signin", "set": False, "refused": tried["code"], "by": by})
            fail("denied", f"Not saved: {tried['message']}")
        S.log({"at": at, "op": "hub-signin", "set": True, "user": user.strip(), "tried": tried["ok"], "code": tried["code"], "by": by})
    return {**hub_signin(), "tried": tried["ok"], "message": tried["message"] if tried["ok"] else f"Saved. It could not be tried yet: {tried['message']}"}


def status(at: str = "") -> dict[str, Any]:
    at = at or now()
    d = default_device()
    rec = (d or {}).get("capabilityState", {}).get("recorder@1") if d else None
    return {"ok": True, "$axf": "phone-connect-status@1", "at": at, "paired": bool(d), "device": device_view(d, at) if d else None,
            "presence": E.presence(d, at) if d else "not paired", "online": E.is_online(d, at) if d else False,
            "devices": len(S.devices()), "pairing": pairing_view(current_pairing(at), at), "features": S.settings()["features"],
            "link": link_state(d, at), "lastSeenAt": (d or {}).get("lastSeenAt", ""), "approvals": _approvals_last(), "hubSignIn": hub_signin(),
            "recorder": rec or {"running": False}, "origin": origin(), "app": app_release(),
            "version": version(), "sites": sites(),  # Phone Connect 2.0: its own version, and every site it opens pages in
            "voice": {**V.summary(), "on": S.feature_on("voice")},  # every command that can be said on the phone
            "signIn": sign_in_view(d), "storage": A.storage(),  # how phones sign in (axHub) and where the records are
            "consoleActive": S.console_active()}  # a console window is active: pop-ups go to the bell, not the phone


def sign_in_view(d: dict | None = None) -> dict[str, Any]:
    """How phones sign in here: the mode, what a phone is told, and how the phone in use signs in."""
    mode = S.sign_in()
    ps = S.paired()
    return {**A.policy(mode), "phone": A.view(d) if d else None, "signedIn": sum(1 for p in ps if A.signed(p)), "withKey": sum(1 for p in ps if not A.signed(p))}


def _approvals_last() -> dict[str, Any]:
    from . import approvals  # late: approvals.py imports this module
    return approvals.last()


SETTINGS_ADDRESS = "view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect"
PAIR_ADDRESS = f"{SETTINGS_ADDRESS}/tab:phone-connect.tabs=pair"


def presence(at: str = "") -> dict[str, Any]:
    """Is a phone there before Amber calls (MCP `phone_status`): paired, online, when it last checked in, and whether
    the link needs Brett (a refused key = re-pair). Read only; never a token."""
    at = at or now()
    d = default_device()
    seen_at = (d or {}).get("lastSeenAt") or ""
    feats = S.settings()["features"]
    return {"ok": True, "$axf": "phone-connect-presence@1", "at": at, "paired": bool(d), "online": bool(d) and E.is_online(d, at),
            "presence": E.presence(d, at) if d else "not paired", "lastSeenAt": seen_at,
            "lastSeenAgo": E.ago(seen_at, at) if E.is_timestamp(seen_at) else "",
            "device": {k: d.get(k) for k in ("deviceId", "name", "appVersion", "capabilities")} if d else None,
            "link": link_state(d, at), "features": feats, "appOutdated": app_outdated(d), "appLatest": app_release()["version"],
            "canOpenPages": bool(d) and E.is_online(d, at) and feats.get("open_url", True) and "open-url@1" in (d.get("capabilities") or [])}


# ---- Phone Connect 2.0: its version, and the sites it opens pages in
#
# 2.0 is the same Phone Connect: the same link (phone-connect@1), the same phone app, the same interface. What it adds
# is how it picks up what lands after it. Until now the only place it could bring to the front was this console
# (`origin()`). The AmberX shell and each app on it say where they live through axf.phone@1 `register_site` when their
# server part loads (never by naming this plugin), and from then on Follow Amber and every caller can open a screen
# there. Nothing registered = exactly today's behaviour. The list is built in memory at start, like the health
# registry: it is not data, so nothing is stored and a plugin that is gone is not in it after a restart.

CONSOLE_SITE = "console"
SITE_ID = re.compile(r"^[a-z][a-z0-9-]{1,39}$", re.ASCII)
SITE_TITLE_MAX = 60
SITES_MAX = 50
_sites: dict[str, dict[str, Any]] = {}


def version() -> str:
    """This plugin's version, read from its manifest (plugin.json) so there is one place to bump."""
    global _version
    if _version is None:
        try:
            import json
            from pathlib import Path
            _version = str(json.loads((Path(__file__).resolve().parents[1] / "plugin.json").read_text("utf-8")).get("version") or "")
        except Exception:  # noqa: BLE001 — a missing manifest never breaks status
            _version = ""
    return _version


_version: str | None = None


def sites() -> list[dict[str, Any]]:
    """Every site the phone can be sent to: this console first (always there), then what registered, by id."""
    return [{"id": CONSOLE_SITE, "title": "Dev Console", "origin": origin(), "default": True, "by": ""},
            *({**_sites[k], "default": False} for k in sorted(_sites))]


def register_site(site_id: Any, site_origin: Any, title: Any = "", by: Any = "") -> dict[str, Any]:
    """The shell or an app says where it lives: an https origin on one of the own sites (never a path, a port trick or
    user info), under a short id. Registering the same id again replaces it. The console's own id is never taken."""
    sid = str(site_id or "").strip()
    if not SITE_ID.match(sid) or sid == CONSOLE_SITE:
        fail("validation", f'a site id is 2 to 40 lower-case letters, digits or dashes, and never "{CONSOLE_SITE}"', {"id": sid[:60]})
    o = str(site_origin or "").strip().rstrip("/")
    try:
        scheme, host, userinfo = E._host(o)
        bare = urlsplit(o)
    except ValueError:
        fail("validation", "a site's origin is an https address, e.g. https://amberx.amberxai.com")
    if scheme != "https:" or userinfo or bare.path or bare.query or bare.fragment:
        fail("validation", "a site's origin is https://<host> and nothing after it")
    if not E.own_site(host):
        fail("denied", f"{host} is not on one of this console's own sites, so the phone is never sent there", {"host": host})
    if sid not in _sites and len(_sites) >= SITES_MAX:
        fail("validation", f"no more than {SITES_MAX} sites")
    _sites[sid] = {"id": sid, "title": (str(title or "").strip() or sid)[:SITE_TITLE_MAX], "origin": f"https://{host}", "by": str(by or "")[:80]}
    return {"ok": True, "site": {**_sites[sid], "default": False}}


def unregister_site(site_id: Any) -> dict[str, Any]:
    """What a plugin calls when it is switched off or uninstalled: its site is gone at once. Unknown = nothing to do."""
    V.unregister(site_id)  # and its voice commands with it: nothing of a plugin that is gone can still be said
    return {"ok": True, "removed": _sites.pop(str(site_id or "").strip(), None) is not None}


def site_origin(site_id: Any = "") -> str:
    """Where a site lives: '' or "console" = this console; an id nobody registered = '' (the caller says not available)."""
    sid = str(site_id or "").strip()
    if not sid or sid == CONSOLE_SITE:
        return origin()
    return (_sites.get(sid) or {}).get("origin", "")


# ---- open a page and bring it to the front (MCP `phone_open_url`)

BROWSERS = E.COMMANDS["open_url"]["arguments"]["browser"]["enum"]
WHERES = E.COMMANDS["open_url"]["arguments"]["where"]["enum"]
OPEN_WAIT_S = 8.0
HOW_WORDS = {"direct": "It is open and in front.", "console-overlay": "It is open in the console app's overlay.",
             "console-app": "The console app is open on it, in front.",
             "notification": "Android would not let it open by itself, so a high-priority notification is on the phone: one tap opens it.",
             "full-screen-intent": "A high-priority notification is on the phone: one tap opens it."}
NOTIFIED_HOWS = ("notification", "full-screen-intent")
WHY_WORDS = {"no-permission": "Not opened: Phone Connect may not display over other apps, so a notification is on the phone and one tap opens it. Allow it on the app's screen and pages open by themselves.",
             "launch-failed": "Not opened: the phone was allowed to open it but nothing came to the front, so a notification is on the phone and one tap opens it."}


def opened_how(c: dict[str, Any]) -> dict[str, Any]:
    """What the phone really did with one open_url command, never more than it said: {answered, opened, notified, how,
    why, message}. `opened` is true only when the phone answered that the page is on screen; a tap-to-open
    notification is `notified`, not opened (an app before 0.3.0 answered `opened: true` for both, so `how` decides);
    no answer yet is neither."""
    res = c.get("result") or {}
    data = res.get("data") or {}
    answered = c.get("status") == "done"
    how = str(data.get("how") or "")
    notified = answered and (how in NOTIFIED_HOWS or data.get("notified") is True)
    opened = answered and not notified and data.get("opened") is not False
    if not answered:
        message = "Sent to the phone; it has not answered yet, so nothing says it opened (read the command for its result)."
    elif notified:
        message = WHY_WORDS.get(str(data.get("why") or ""), HOW_WORDS["notification"])
    elif opened:
        message = HOW_WORDS.get(how, "The phone opened it.")
    else:
        message = "The phone took it and opened nothing (an overlay verb, or nothing to open)."
    return {"answered": answered, "opened": opened, "notified": notified, "how": how, "why": str(data.get("why") or ""), "message": message}


def open_page(url: Any, browser: Any = "", by: dict | None = None, device_id: str = "", wait_s: float = OPEN_WAIT_S) -> dict[str, Any]:
    """Open an https page on one of Brett's own sites (amberxai.com) on the paired phone, in Chrome or the default
    browser, in front. Waits a few seconds for the phone's answer, so the caller hears what really happened:
    `opened` with `how: direct` (in front), or `notified` with `how: notification` and `why` (it did not open; a
    notification waits for one tap). No answer in time is neither."""
    browser = str(browser or "chrome")
    if browser not in BROWSERS:
        fail("validation", f"browser must be one of {', '.join(BROWSERS)}")
    if not isinstance(url, str) or not url.strip():
        fail("validation", "url is needed: an https amberxai.com address")
    url = url.strip()
    try:
        scheme, host, _ = E._host(url)  # noqa: SLF001 — the engine's own url reader
    except (ValueError, KeyError):
        scheme, host = "", ""
    if scheme == "https:" and not E.own_site(host):
        fail("denied", f"{host} is not one of your own sites ({', '.join(E.OWN_SITES)}): this tool opens only those")
    r = send("open_url", {"url": url, "where": "browser", "browser": browser}, by or {"kind": "service", "who": "console", "via": "console"}, device_id)
    c = _wait(r["id"], wait_s)
    res = c.get("result") or {}
    if c["status"] == "failed":
        raise PhoneError((res.get("error") or E.wire_error("unexpected", "the phone failed to open it")))
    o = opened_how(c)
    return {"ok": True, "id": r["id"], "status": c["status"], "opened": o["opened"], "notified": o["notified"], "how": o["how"], "why": o["why"],
            "browser": browser, "url": url, "message": o["message"]}


def _wait(cid: str, wait_s: float) -> dict[str, Any]:
    """The command once it is done or failed, or as it stands when the wait runs out."""
    import time
    end = time.time() + max(0.0, wait_s)
    c = command(cid)["command"]
    while time.time() < end and c["status"] not in ("done", "failed"):
        time.sleep(0.25)
        c = command(cid)["command"]
    return c


def state(at: str = "") -> dict[str, Any]:
    """Everything the settings tab shows, in one read (REST GET state, MCP phone_connect_state, `axf phone state`), with
    the console-control@1 addresses that open each part (console_show / console_open)."""
    at = at or now()
    devs = devices(at)
    return {"ok": True, "$axf": "phone-connect-state@1", "status": status(at), "devices": devs, "settings": S.settings(),
            "commands": [command_view(c) for c in S.commands(limit=20)],
            "links": {"settings": SETTINGS_ADDRESS, "tabs": {t: f"tab:phone-connect.tabs={t}" for t in ("pair", "phones", "features", "activity")},  # axf-not-plugin:activity (a tab of this panel)
                      "devices": {d["deviceId"]: f"row:device/{d['deviceId']}" for d in devs},
                      "features": {k: f"setting:phone-connect.feature.{k}" for k in S.FEATURES},
                      "actions": {"open": "phone.open", "device": "phone.device:<deviceId>", "tab": "phone.tab:<pair|phones|features|activity>"}}}


def json_text(v: Any) -> str:
    import json
    return json.dumps(v, ensure_ascii=False)


class PhoneCapability:
    """axf.phone@1: other plugins reach the phone without naming this one. Every method raises PhoneError on a wire error.
    Deciding an approval is not here and never will be (personOnly)."""

    version = "axf.phone@1"

    def status(self) -> dict[str, Any]:
        return status()

    def available(self) -> bool:
        d = default_device()
        return bool(d) and E.is_online(d, now())

    def send(self, command: str, arguments: dict | None = None, *, by: dict | None = None, device_id: str = "", approval_id: str = "", correlation_id: str = "") -> dict[str, Any]:
        return send(command, arguments, by or {"kind": "service", "who": "console", "via": "console"}, device_id, approval_id, correlation_id)

    def open_url(self, url: str, *, by: dict | None = None, where: str = "overlay") -> dict[str, Any]:
        return self.send("open_url", {"url": url, "where": where}, by=by)

    def notify(self, kind: str, title: str, body: str = "", *, notify_id: str, url: str = "", priority: str = "normal", by: dict | None = None) -> dict[str, Any]:
        args = {"kind": kind, "title": title[: E.LIMITS["title"]], "notifyId": notify_id, "priority": priority}
        if body:
            args["body"] = body[: E.LIMITS["body"]]
        if url:
            args["url"] = url
        return self.send("notify", args, by=by)

    def approval(self, approval_id: str, *, kind: str = "approval", tool: str = "", summary: str = "", seconds_left: int = 0, by: dict | None = None) -> dict[str, Any]:
        args: dict[str, Any] = {"approvalId": approval_id, "kind": kind}
        if tool:
            args["tool"] = tool[: E.LIMITS["tool"]]
        if summary:
            args["summary"] = summary[: E.LIMITS["summary"]]
        if seconds_left:
            args["secondsLeft"] = int(seconds_left)
        return self.send("approval", args, by=by)

    def command(self, cid: str) -> dict[str, Any]:
        return command(cid)

    def presence(self) -> dict[str, Any]:
        return presence()

    def follow(self, address: str, *, by: dict | None = None, site: str = "") -> dict[str, Any]:
        """Follow Amber on the phone: bring the console to the front there at a console-control@1 address (or an
        action deep link such as `hub.review:<id>`). A no-op when the switch is off or no phone is online. Only ever
        opens the console's own page, or, with `site`, the same address on a registered site (the AmberX shell, an
        app on it); a site nobody registered answers not available. Never raises."""
        address = str(address or "").strip()[:500]
        if not address:
            return {"ok": False, "shown": False, "message": "nothing to show"}
        base = site_origin(site)
        if not base:
            return {"ok": False, "shown": False, "available": False, "message": f"{str(site)[:40]} is not available: nothing by that name has registered with Phone Connect"}
        if not S.feature("follow"):
            return {"ok": True, "shown": False, "message": "Follow Amber on the phone is off (Settings → Plugins → Phone Connect → Features)"}
        if not self.available():
            return {"ok": True, "shown": False, "message": f"the phone is {status()['presence']}"}
        from urllib.parse import quote
        url = f"{base}/?axf-open={quote(address, safe=':/=.,_-')}"
        try:
            r = send("open_url", {"url": url}, by or {"kind": "service", "who": "follow", "via": "console"})
        except PhoneError as e:
            return {"ok": False, "shown": False, "message": e.err["message"], "error": e.err}
        return {"ok": True, "shown": True, "id": r["id"], "url": url, "message": "the phone is opening the console there" if base == origin() else f"the phone is opening {site} there"}

    # Phone Connect 2.0: the AmberX shell and its apps say where they live, so the phone can be sent there (see `sites`)
    def sites(self) -> list[dict[str, Any]]:
        return sites()

    def register_site(self, site_id: str, origin: str, *, title: str = "", by: str = "") -> dict[str, Any]:  # noqa: A002
        return register_site(site_id, origin, title, by)

    def unregister_site(self, site_id: str) -> dict[str, Any]:
        return unregister_site(site_id)

    # voice control: the shell and its apps hand over their commands, and each can then be said on the phone (voice.py)
    def register_commands(self, site_id: str, commands: list[dict[str, Any]], *, run: Any = None, title: str = "", by: str = "") -> dict[str, Any]:
        return register_commands(site_id, commands, run, title, by)

    def unregister_commands(self, site_id: str) -> dict[str, Any]:
        return unregister_commands(site_id)

    def voice_commands(self, site_id: str = "") -> list[dict[str, Any]]:
        return V.commands(site_id)

    def voice_run(self, text: str, *, by: dict | None = None, front: str = "") -> dict[str, Any] | None:
        """Run a phrase as if it was said on the phone (a session, a test): None when no registered command fits.
        Refused while Voice is switched off, like the phone's own."""
        if not S.feature_on("voice"):
            fail("denied", "Voice is switched off in Settings → Plugins → Phone Connect")
        return voice_run(text, by=by, device=default_device(), front=front)

    # axHub tool names that the console answers from the paired phone first (callers keep their names). recorder_start
    # is not here: its approval is the hub's (decision #108); the hub's adapter relays it with the approvalId.
    HUB_TOOLS = {"amberx.open_url": "open_url", "phone.open_url": "open_url", "amberx.recorder_stop": "recorder.stop",
                 "phone.recorder_stop": "recorder.stop", "amberx.recorder_status": "recorder.status", "phone.recorder_status": "recorder.status"}

    def hub_tool(self, tool: str, arguments: dict | None = None, *, by: dict | None = None, wait_s: float = 12) -> dict[str, Any] | None:
        """An axHub `amberx.*` / `phone.*` call answered by the paired phone: None when no phone is online (the caller
        goes on to axHub as before), else {ok, output (text, like the hub's), command}. Never raises."""
        cmd = self.HUB_TOOLS.get(tool)
        if not cmd or not self.available():
            return None
        args = dict(arguments or {})
        if cmd == "open_url":
            # a caller that names only a browser wants the page in that browser (chrome | default), in front; one that
            # says where: overlay gets the console app first (its overlay, or the app in front), the browser after it
            where = args.get("where") if args.get("where") in WHERES else "browser" if args.get("browser") else "overlay"
            args = {"url": str(args.get("url") or ""), "where": where,
                    **({"browser": args["browser"]} if args.get("browser") in BROWSERS else {})}
        else:
            args = {}
        try:
            r = send(cmd, args, by or {"kind": "service", "who": "hub-tool", "via": "hub"})
        except PhoneError as e:
            return {"ok": False, "output": e.err["message"], "error": e.err}
        import time
        end = time.time() + max(0.0, wait_s)
        c = r["command"]
        while time.time() < end and c["status"] not in ("done", "failed"):
            time.sleep(0.5)
            c = command(r["id"])["command"]
        res = c.get("result") or {}
        if c["status"] == "failed":
            return {"ok": False, "output": (res.get("error") or {}).get("message", "the phone failed"), "command": c}
        data = res.get("data") or {}
        if cmd == "recorder.status":
            data = data or (status().get("recorder") or {})
        opened = opened_how(c) if cmd == "open_url" else None
        text = {"open_url": (opened or {}).get("message", ""),
                "recorder.stop": "Phone Connect stopped the recorder", "recorder.status": json_text(data)}[cmd]
        return {"ok": True, "output": text, "command": c, "data": data, **({"opened": opened} if opened else {})}

    def push_alert(self, alert: dict[str, Any], notify_id: str = "", url: str = "", overlay_only: bool = False) -> dict[str, Any]:
        """The alert hub's phone channel: one console alert (it already passed axf.notify@1) as a phone notification
        and its pop-up in the overlay. `overlay_only`: an alert whose type has Phone push off but the Console pop-up or
        Web push / ntfy on, shown in the phone's overlay only (no system notification)."""
        sev = str(alert.get("severity") or "info")
        kind = "alert" if sev in ("error", "critical") else "fix" if str(alert.get("source") or "").startswith(("fix", "build")) else "fyi"
        d = default_device()
        link = url if url.startswith("https://") and d and not E.url_errors(url, d, origin()) else ""
        args = {"kind": kind, "title": str(alert.get("title") or "Console alert")[: E.LIMITS["title"]], "notifyId": (notify_id or "phone-connect.direct")[: E.LIMITS["tool"]],
                "priority": "high" if sev in ("error", "critical") else "normal"}
        if alert.get("body"):
            args["body"] = str(alert["body"])[: E.LIMITS["body"]]
        if link:
            args["url"] = link
        # held, not refused, when the phone is only not polling right now: it goes out on its next check-in
        return send("notify", args, {"kind": "service", "who": "alerts", "via": "console"}, hold=True, overlay_only=overlay_only)


# ---- systems check (health@1): "Phone offline / not paired" with an auto-fix that re-sends the pairing notice

HEALTH_ID = "phone-connect"
OFFLINE_RED_S = 600  # paired and watched, but silent this long = red
# Paired, not watched, and silent this long = red as well: every phone push fails while it is offline, so after a day
# nothing has told its owner anything (Dec 6 2026: ten days of pipeline alerts went to a phone that was offline).
OFFLINE_SILENT_RED_S = 24 * 3600
# The Phone Connect app this console is built with: apps/phone-connect/app/build.gradle.kts `versionName` (and the
# `APP_VERSION` the app says in its hello). Bump the three together. A phone on an older one still works, but it lacks
# what the newer app added (0.3.0: the console opens by itself and approvals float on screen; 0.4.0: the bubble's web
# panel, pop-ups as a floating card, the overlay settings and feature map; 0.4.1: the recorders work, since the app now
# reports overlay-menu@1, the video and audio recorder report the contract's states, and Record call has its call-capture
# helper), so the console says so and offers the update.
APP_VERSION = "0.4.1"
APP_PROJECT = "phone-connect"  # its project name in the app catalog (app-catalog@1)
APPS_VIEW = "view:axhub-apps"  # control@1 address of the console's Apps page (the console's own copy of the app catalog)
UPDATE_NOTIFY_ID = "phone-connect.direct"


def app_url() -> str:
    """The console's Apps page, where the phone downloads and installs the app (nothing on the hub's web UI)."""
    return f"{origin()}/?axf-open={APPS_VIEW}"


def app_where() -> str:
    return f"the console's Apps page → Phone Connect → Download ({app_url()})"


def _ver(v: Any) -> tuple[int, ...]:
    """A version as numbers ("0.10.0" > "0.9.1"); unknown or odd = () = older than everything."""
    try:
        return tuple(int(x) for x in str(v or "").split("-")[0].split("."))
    except ValueError:
        return ()


def app_release() -> dict[str, Any]:
    """The Phone Connect app to be on: {version, published, ready, build, builtAt, url, where}. `published` is what
    the app catalog holds (main's CI builds the signed APK, the console files it on its Apps page); `ready` = the
    download there is this version or newer, so a link to it installs the right one. Read only; no catalog = not ready."""
    pub: dict[str, Any] = {}
    try:
        import json
        import app_catalog  # the console server's module (app-catalog@1); absent in a bare test = nothing published
        folder = app_catalog.default_dir()
        cat = json.loads((folder / "catalog.json").read_text("utf-8")) if folder else {}
        app = next((a for a in cat.get("apps", []) if isinstance(a, dict) and a.get("project") == APP_PROJECT), None)
        pub = app.get("latest") if app and isinstance(app.get("latest"), dict) else {}
    except Exception:  # noqa: BLE001 — no catalog, or a damaged one: nothing is published as far as this goes
        pub = {}
    published = str(pub.get("version") or "")
    version = published if _ver(published) > _ver(APP_VERSION) else APP_VERSION
    return {"version": version, "published": published, "ready": bool(published) and _ver(published) >= _ver(version),
            "build": pub.get("build"), "builtAt": pub.get("builtAt") or "", "url": app_url(), "where": app_where()}


def app_outdated(d: dict | None) -> bool:
    """Is this phone's app older than the current one? Unknown or odd versions count as old."""
    return bool(d) and _ver(d.get("appVersion")) < _ver(app_release()["version"])


def offer_update(d: dict, at: str = "") -> dict[str, Any] | None:
    """Send the phone the install link, once per version: a notification whose tap opens the console's Apps page. Only when the
    phone's app is older and the new one is really there to download. Called on every hello; never raises."""
    try:
        rel = app_release()
        if d.get("state") != "paired" or not rel["ready"] or not app_outdated(d):
            return None
        ref = f"app-update:{rel['version']}"
        if any(c.get("correlationId") == ref for c in S.commands(d["deviceId"], limit=1000)):
            return None  # already offered (commands are kept KEEP_DAYS: a phone still behind after that hears it again)
        return send("notify", {"kind": "fyi", "title": f"Phone Connect {rel['version']} is ready: tap to install",
                               "body": f"This phone runs {d.get('appVersion') or 'an older one'}. Download it from the console's Apps page and install it over the old one; it keeps its pairing.",
                               "url": app_url(), "notifyId": UPDATE_NOTIFY_ID},
                    {"kind": "service", "who": "phone-connect", "via": "console"}, d["deviceId"], correlation_id=ref, at=at, hold=True)
    except Exception:  # noqa: BLE001 — an offer that can't go out never breaks the phone's hello
        return None


def health_probe(at: str = "") -> dict[str, Any]:
    at = at or now()
    retire_stale(at)  # old pairings a newer one replaced are archived here, so the check and every send see one phone
    paired = S.paired()
    ls = link_state(default_device(), at)
    if ls["state"] == "disconnected":
        rej = ls["rejected"]
        return {"status": "error", "summary": "A phone is trying to connect with an old key: re-pair it in Settings → Plugins → Phone Connect. Until then approvals, pages and notifications don't reach it.",
                "details": [f"The console refused its key {rej['count']} time(s), last {E.ago(rej['at'], at)} ({rej['code']}).",
                            "On the phone: open Phone Connect, tap Re-pair, type the new code.", "Auto fix makes the code and sends you a notice with it."],
                "link": PAIR_ADDRESS}
    if not paired:
        revoked = [d for d in S.devices() if d.get("state") == "revoked"]
        return {"status": "warn", "summary": "No phone is paired with Phone Connect: pushes, approvals on the phone and the recorder can't reach you." + (" The last one was revoked." if revoked else ""),
                "details": ["Auto fix makes a pairing code and sends you a notice with it.", "Or: Settings → Plugins → Phone Connect → New code, then type it in the Phone Connect app."],
                "link": SETTINGS_ADDRESS}
    d = sorted(paired, key=lambda x: x.get("lastSeenAt") or "", reverse=True)[0]
    if E.is_online(d, at):
        if app_outdated(d):
            rel = app_release()
            return {"status": "warn", "summary": f"{d['name']} runs Phone Connect {d.get('appVersion') or '?'}, older than {rel['version']}: update it so the phone has everything this console sends it (the overlay bubble's panel, floating pop-ups, approvals with Approve / Deny).",
                    "details": [f"On the phone: {app_where()}, install it over the old one." if rel["ready"]
                                else f"{rel['version']} is not on the console's Apps page yet (it lands with the next green build of main); the phone gets the install link by itself when it is.",
                                "Open Phone Connect once afterwards; it keeps its pairing.",
                                "Or: Settings → Plugins → Phone Connect → Phones → Send install link."],
                    "link": f"row:device/{d['deviceId']}"}
        return {"status": "ok", "summary": f"{d['name']} is online (Phone Connect).", "details": []}
    silent = (E.ms(at) - E.ms(d["lastSeenAt"])) / 1000 if E.is_timestamp(d.get("lastSeenAt")) else 1e9
    pres = E.presence(d, at)
    lost = silent > OFFLINE_SILENT_RED_S
    red = (d.get("watch", {}).get("on") and silent > OFFLINE_RED_S) or lost
    summary = (f"{d['name']} is {pres}: no phone alert has reached it since then (failed builds, a stalled build, a red main). Open Phone Connect on it."  # theme-ok (the CI state, not a colour)
               if lost else f"{d['name']} is {pres}: pushes, approvals and the recorder wait until it polls again.")
    return {"status": "error" if red else "warn", "summary": summary,
            "details": ["Open the Phone Connect app on the phone, or switch its watch on.",
                        *(["If it stays offline: Settings → Plugins → Phone Connect → New code, then Re-pair in the app with that code."] if lost else []),
                        "Auto fix sends you a notice to open it (and a fresh pairing code if it was unpaired)."],
            "link": f"row:device/{d['deviceId']}"}


def health_fix(at: str = "") -> dict[str, Any]:
    """Re-send the pairing notice: a fresh code when nothing is paired, else a notice to open the app. Through the alert
    hub (axf.notify@1 decides where it goes: web push / ntfy, AmberX while it exists)."""
    at = at or now()
    paired = S.paired()
    if not paired or link_state(default_device(), at)["state"] == "disconnected":
        p = current_pairing(at) or pair_start({"kind": "service", "who": "systems-check", "via": "console"}, at)["pairing"]  # axf-not-plugin:systems-check (actor name)
        _alert("pair", "notice", f"Pair your phone: code {p['code']} in the Phone Connect app (10 min)", "warning")
        return {"state": "done", "message": f"Pairing code {p['code']} issued and sent as a notice.", "link": SETTINGS_ADDRESS}
    d = sorted(paired, key=lambda x: x.get("lastSeenAt") or "", reverse=True)[0]
    _alert("offline", d["deviceId"], f"{d['name']} is offline: open Phone Connect on it", "warning")
    return {"state": "started", "message": f"Sent a notice to open Phone Connect on {d['name']}.", "waitS": 300}


_health_done = False


def ensure_health() -> bool:
    """Registers the check once axf.health@1 is there (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    import plugin_services
    reg = plugin_services.get("axf.health@1")
    if reg is None:
        return False
    try:
        reg.register({"id": HEALTH_ID, "label": "Phone Connect (phone paired and online)", "service": "phone", "order": 45, "severity": "error",  # an offline phone can be red (a check filed as warn is capped at amber)
                      "run": lambda: health_probe(),
                      "breaks": "Without a paired, online phone, notifications, approval prompts on the phone, open-a-page and the audio recorder can't reach you.",
                      "instructions": [f"Install or update the Phone Connect app ({APP_VERSION} or newer) on the phone: {app_where()}.",
                                       "Settings → Plugins → Phone Connect → New code (or Re-pair when it says disconnected).",
                                       "Open the Phone Connect app, sign in to axHub when it asks, type the code, tap Pair.", "Switch Watch on so the link stays open.",
                                       "For pages that come to the front by themselves: in the app, tap Allow opening pages in front."],
                      "autoFix": {"label": "Re-send the pairing notice", "run": lambda: health_fix()}}, "phone-connect")
    except Exception:  # noqa: BLE001 — the plugin works without its health item
        return False
    _health_done = True
    return True
