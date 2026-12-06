"""The overlay menu (overlay-menu@1): the console API of the phone overlay's drop-down menu.

Contract: framework/spec/OVERLAY-MENU.md; reference engine framework/core/overlay-menu.mjs. This module is its Python
side: it reads the registry snapshot framework/schemas/overlay-menu.json for every name (items, commands, settings,
reasons, the call-record words) and ports the parts the server needs (normSettings, validateSettings, normState,
validateState, argumentErrors, the rows of menuRows). Without the snapshot every route answers `unavailable`.

Console routes (mounted on the plugin's router, /api/plugins/phone-connect/…):
  GET  overlay-menu                 the items with their live state, the phone's presence, the settings
  GET  overlay-menu/settings        phoneConnect.overlayMenu.*: item order + shown, callRecord.mode, bgVideo.camera,
                                    bgVideo.quality, bgAudio.micToo
  PUT  overlay-menu/settings        change some of them (nested object or flat full keys); the rest stay
  POST overlay-menu/state           the phone reports its menu state (device token, never the console token)
  POST overlay-menu/command {command, arguments?, deviceId?, approvalId?, wait?}   queue one overlay.* command
  GET  overlay-menu/capabilities    what each item can do, and the plain statement of what call record records

Device routes (the plugin's device_router, /api/plugins/phone-connect/device/…: the address a phone reaches with only
its device token):
  POST overlay-menu/state           the same report
  GET  overlay-menu/settings        the settings the phone's menu draws from

Commands ride the existing phone-connect@1 queue (service.send): `register()` adds the overlay.* commands and the
capability `overlay-menu@1` to the link's tables from the snapshot, so every dispatch check applies unchanged: the
phone must be paired, report the capability and be online (`offline`: "Phone offline: …"), and a recorder start is
policy `confirm`. A confirm from Brett's own signed-in console is the press itself; a session (token, MCP, CLI, voice)
needs an `approvalId` and is answered `confirmation_required` without one. The mic track is a setting, never an
argument (`mic`, `micToo` are refused).

Data (data-store@1 namespace `phone`, rows on axf-data: services/axf-data/tables.py):
  overlay-menu/settings.json           phone_overlay_settings   the settings, one row
  overlay-menu/state/<deviceId>.json   phone_overlay_state      the last state each phone reported, one row per phone
The live state is the newer of that row and the phone's `capabilityState["overlay-menu@1"]` (hello and results).
"""
# ruff: noqa: N803 — deviceId is the query parameter's name on the wire
from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from . import engine as E
from . import service as svc
from . import store as S

router = APIRouter()
device_router = APIRouter()

SNAPSHOT = Path(os.environ.get("AXF_OVERLAY_MENU_SNAPSHOT") or E.ROOT / "framework/schemas/overlay-menu.json")
SETTINGS_FILE = "overlay-menu/settings.json"
STATE_DIR = "overlay-menu/state"
SETTINGS_TAG = "overlay-menu-settings@1"
TTL = {"allow": 30, "confirm": 120}  # seconds a queued command waits for the phone (as recorder.stop / recorder.start)
WAIT_MAX_S = 15
HTTP = {"invalid": 400, "validation": 422, "denied": 403, "not_found": 404, "unpaired": 409, "revoked": 410, "expired": 410, "offline": 409,
        "timeout": 504, "unavailable": 503, "confirmation_required": 428, "consent_required": 409, "unexpected": 500}


def _load() -> dict[str, Any] | None:
    try:
        reg = json.loads(SNAPSHOT.read_text())
    except (OSError, ValueError):
        return None
    return reg if isinstance(reg, dict) and isinstance(reg.get("commands"), dict) and isinstance(reg.get("items"), dict) else None


REG: dict[str, Any] | None = _load()


def reg() -> dict[str, Any]:
    if REG is None:
        svc.fail("unavailable", "the overlay-menu@1 contract snapshot (framework/schemas/overlay-menu.json) is missing on this console")
    return REG  # type: ignore[return-value]


def register() -> bool:
    """Add the overlay.* commands and the capability to the phone-connect@1 link tables (once; an entry the link's own
    registry already has is left as it is). False when the snapshot is missing."""
    if REG is None:
        return False
    cap = REG["capability"]
    if cap not in E.CAPABILITIES:
        E.CAPABILITIES.append(cap)
    for name, c in REG["commands"].items():
        E.COMMANDS.setdefault(name, {"label": c["label"], "policy": c["policy"], "capability": cap, "wire": name, "ttl": TTL.get(c["policy"], 30),
                                     "required": [], "arguments": {k: {"enum": list(a["enum"])} for k, a in c["arguments"].items()}})
        E.FORBIDDEN_ARGUMENTS.setdefault(name, list(REG["forbiddenArguments"]))
    return True


register()

# ---- helpers (the engine's, ported)


def _obj(v: Any) -> bool:
    return isinstance(v, dict)


def _err(path: str, message: str) -> dict[str, str]:
    return {"path": path, "message": message}


def is_item_id(v: Any) -> bool:
    r = reg()
    return isinstance(v, str) and len(v) <= r["limits"]["item"] and re.search(r["patterns"]["item"], v) is not None


def is_timestamp(v: Any) -> bool:
    return isinstance(v, str) and re.search(reg()["patterns"]["iso"], v) is not None and not math.isnan(E.ms(v))


def _stamp(v: Any) -> str:
    return v if is_timestamp(v) else ""


def _reason_word(v: Any) -> str:
    r = reg()
    s = v[: r["limits"]["reason"]] if isinstance(v, str) else ""
    return s if re.search(r["patterns"]["reason"], s) else ""


def _caution(reason: str) -> bool:
    return (reg()["reasons"].get(reason) or {}).get("caution") is True


def _dig(o: Any, path: str) -> Any:
    for k in path.split("."):
        o = o.get(k) if _obj(o) else None
    return o


def _read(src: dict, key: str) -> Any:
    """A setting from the nested object or its flat full key (the flat key wins)."""
    return src[key] if key in src else _dig(src, reg()["settings"][key]["path"])


# ---- settings


def norm_settings(raw: Any) -> dict[str, Any]:
    """The full settings object from whatever is stored (engine normSettings): stored order kept, a repeated id counts
    once, a row for an id this console does not know is kept, registered items the list lacks are appended, shown."""
    r = reg()
    src = raw if _obj(raw) else {}
    pre = r["settingsPrefix"]

    def pick(path: str) -> Any:
        s = r["settings"][f"{pre}.{path}"]
        v = _read(src, f"{pre}.{path}")
        if s["type"] == "boolean":
            return v if isinstance(v, bool) else s["default"]
        return v if isinstance(v, str) and v in s["values"] else s["default"]

    rows = _read(src, f"{pre}.items")
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for row in (rows if isinstance(rows, list) else [])[: r["limits"]["items"]]:
        iid = row if isinstance(row, str) else row.get("id") if _obj(row) else ""
        if not is_item_id(iid) or iid in seen:
            continue
        seen.add(iid)
        items.append({"id": iid, "shown": not (_obj(row) and row.get("shown") is False)})
    items.extend({"id": iid, "shown": True} for iid in r["items"] if iid not in seen)
    return {"items": items, "callRecord": {"mode": pick("callRecord.mode")},
            "bgVideo": {"camera": pick("bgVideo.camera"), "quality": pick("bgVideo.quality")}, "bgAudio": {"micToo": pick("bgAudio.micToo")}}


def flat_settings(settings: dict[str, Any]) -> dict[str, Any]:
    return {key: _dig(settings, s["path"]) for key, s in reg()["settings"].items()}


def validate_settings(raw: Any) -> list[dict[str, str]]:
    """Errors in a settings object (engine validateSettings); unknown keys are fine, the registry is open."""
    r = reg()
    if not _obj(raw):
        return [_err("", "settings must be an object")]
    out: list[dict[str, str]] = []
    items = _read(raw, f"{r['settingsPrefix']}.items")
    if items is not None:
        if not isinstance(items, list):
            out.append(_err("items", "items must be a list"))
        else:
            seen: set[str] = set()
            for i, row in enumerate(items):
                if not _obj(row) or not is_item_id(row.get("id")):
                    out.append(_err(f"items[{i}].id", "an item row needs an id"))
                elif row["id"] in seen:
                    out.append(_err(f"items[{i}].id", f"item {row['id']} is listed twice"))
                else:
                    seen.add(row["id"])
                if _obj(row) and not isinstance(row.get("shown"), bool):
                    out.append(_err(f"items[{i}].shown", "shown must be true or false"))
    for key, s in r["settings"].items():
        if s["type"] == "items":
            continue
        v = _read(raw, key)
        if v is None:
            continue
        if s["type"] == "boolean":
            if not isinstance(v, bool):
                out.append(_err(s["path"], f"{s['path']} must be true or false"))
        elif not isinstance(v, str) or v not in s["values"]:
            out.append(_err(s["path"], f"{s['path']} must be one of {', '.join(s['values'])}"))
    return out


def settings() -> dict[str, Any]:
    return norm_settings(S._pd().read_json(SETTINGS_FILE, {}))


def save_settings(patch: dict[str, Any], by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Change the settings the patch names (nested or flat keys) and keep the rest. Raises `validation` on a bad value."""
    r = reg()
    at = at or svc.now()
    errors = validate_settings(patch)
    if errors:
        svc.fail("validation", "; ".join(e["message"] for e in errors), {"fields": [e["path"] for e in errors]})
    with S.LOCK:
        merged: dict[str, Any] = flat_settings(settings())
        for key in r["settings"]:
            v = _read(patch, key)
            if v is not None:
                merged[key] = v
        new = norm_settings(merged)
        S._pd().write_json(SETTINGS_FILE, {"$axf": SETTINGS_TAG, **new, "updatedAt": at, "updatedBy": str(by.get("who") or "")[:160]})
    S.log({"at": at, "op": "overlay-menu.settings", "ok": True, "from": by})
    return new


def settings_view() -> dict[str, Any]:
    r = reg()
    s = settings()
    return {"ok": True, "$axf": SETTINGS_TAG, "prefix": r["settingsPrefix"], "settings": s, "flat": flat_settings(s),
            "catalog": r["settings"], "items": {iid: {k: d[k] for k in ("id", "label", "kind", "icon")} for iid, d in r["items"].items()},
            "callRecord": r["callRecord"]}


# ---- state


def norm_item_state(raw: Any, item_id: str) -> dict[str, Any]:
    r = reg()
    src = raw if _obj(raw) else {}
    state = src.get("state") if src.get("state") in r["states"] else "off"
    reason = _reason_word(src.get("reason"))
    if state == "error":
        reason = reason or "failed"
    elif state == "unavailable":
        reason = reason or "not-supported"
    elif state == "on":
        reason = reason if _caution(reason) else ""
    else:
        reason = ""
    recorder = (r["items"].get(item_id) or {}).get("kind", "recorder") == "recorder"
    f = src.get("file")
    file = f[: r["limits"]["file"]] if recorder and state in ("on", "off", "error") and isinstance(f, str) else ""
    return {"id": item_id, "state": state, "since": _stamp(src.get("since")), "file": file, "reason": reason}


def norm_state(raw: Any) -> dict[str, Any]:
    """The whole menu state (engine normState): one row per registered item in registry order (a missing one is `off`),
    then any later item the phone reported. `items` may arrive as a list or keyed by id."""
    r = reg()
    src = raw if _obj(raw) else {}
    rows = src.get("items")
    rows = rows if isinstance(rows, list) else [{**(v if _obj(v) else {}), "id": k} for k, v in rows.items()] if _obj(rows) else []
    given: dict[str, dict] = {}
    for row in rows[: r["limits"]["items"]]:
        if _obj(row) and is_item_id(row.get("id")) and row["id"] not in given:
            given[row["id"]] = row
    items = [norm_item_state(given.get(iid), iid) for iid in r["items"]]
    items.extend(norm_item_state(row, iid) for iid, row in given.items() if iid not in r["items"])
    return {"$axf": r["tag"], "at": _stamp(src.get("at")), "open": src.get("open") is True, "items": items}


def validate_state(raw: Any) -> list[dict[str, str]]:
    """Strict errors in a reported state (engine validateState): what a bad report is answered `validation` with."""
    r = reg()
    if not _obj(raw):
        return [_err("", "state must be an object")]
    out: list[dict[str, str]] = []
    lim = r["limits"]
    if raw.get("$axf") != r["tag"]:
        out.append(_err("$axf", f"$axf must be {r['tag']}"))
    if not is_timestamp(raw.get("at")):
        out.append(_err("at", "at must be an ISO time"))
    if not isinstance(raw.get("open"), bool):
        out.append(_err("open", "open must be true or false"))
    rows = raw.get("items")
    if not isinstance(rows, list):
        return [*out, _err("items", "items must be a list")]
    if len(rows) > lim["items"]:
        out.append(_err("items", f"at most {lim['items']} items"))
    seen: dict[str, dict] = {}
    for i, row in enumerate(rows):
        p = f"items[{i}]"
        if not _obj(row):
            out.append(_err(p, "an item must be an object"))
            continue
        iid, state, since, file, reason = row.get("id"), row.get("state"), row.get("since"), row.get("file"), row.get("reason")
        if not is_item_id(iid):
            out.append(_err(f"{p}.id", "bad item id"))
        elif iid in seen:
            out.append(_err(f"{p}.id", f"item {iid} is listed twice"))
        else:
            seen[iid] = row
        if state not in r["states"]:
            out.append(_err(f"{p}.state", f"state must be one of {', '.join(r['states'])}"))
        if since != "" and not is_timestamp(since):
            out.append(_err(f"{p}.since", "since must be an ISO time or empty"))
        kind = (r["items"].get(iid) or {}).get("kind") if isinstance(iid, str) else None
        if not isinstance(file, str) or len(file) > lim["file"]:
            out.append(_err(f"{p}.file", f"file must be a string of at most {lim['file']}"))
        elif file and (kind == "switch" or state in ("starting", "unavailable")):
            out.append(_err(f"{p}.file", "no file on a switch, or while starting or unavailable"))
        if not isinstance(reason, str) or (reason != "" and (len(reason) > lim["reason"] or not re.search(r["patterns"]["reason"], reason))):
            out.append(_err(f"{p}.reason", "reason must be a word or empty"))
        elif state in ("error", "unavailable") and not reason:
            out.append(_err(f"{p}.reason", f"{state} needs a reason"))
        elif state in ("off", "starting") and reason:
            out.append(_err(f"{p}.reason", f"no reason on {state}"))
        elif state == "on" and reason and not _caution(reason):
            out.append(_err(f"{p}.reason", "on carries only a caution reason"))
    for iid, d in r["items"].items():
        if iid not in seen:
            out.append(_err("items", f"item {iid} is missing"))
        for other in d.get("excludes") or []:
            if iid < other and (seen.get(iid) or {}).get("state") == "on" and (seen.get(other) or {}).get("state") == "on":
                out.append(_err("items", f"{iid} and {other} cannot both be on"))
    return out


def _state_file(device_id: str) -> str:
    return f"{STATE_DIR}/{device_id}.json"


def take_state(d: dict, body: Any, at: str = "") -> dict[str, Any]:
    """The phone's report (the state itself, or {state}): checked strictly, kept as that phone's row, and answered
    with the settings its menu draws from. Counts as the phone checking in."""
    at = at or svc.now()
    raw = body.get("state") if _obj(body) and _obj(body.get("state")) else body
    errors = validate_state(raw)
    if errors:
        svc.fail("validation", "; ".join(e["message"] for e in errors[:8]), {"fields": [e["path"] for e in errors]})
    st = norm_state(raw)
    with S.LOCK:
        S._pd().write_json(_state_file(d["deviceId"]), {**st, "deviceId": d["deviceId"], "receivedAt": at})
        S.save_device(E.seen(S.device(d["deviceId"]) or d, at, {reg()["capability"]: st}))
    return {"ok": True, "at": at, "state": st, "settings": settings()}


def live_state(d: dict | None) -> dict[str, Any]:
    """{state, reported, receivedAt, source}: the newer of the phone's stored report and its capabilityState entry."""
    if not d:
        return {"state": norm_state(None), "reported": False, "receivedAt": "", "source": ""}
    row = S._pd().read_json(_state_file(d["deviceId"]), None)
    cap = (d.get("capabilityState") or {}).get(reg()["capability"])
    best: tuple[float, dict, str, str] | None = None
    for raw, source, received in ((row, "report", (row or {}).get("receivedAt", "") if _obj(row) else ""), (cap, "capabilityState", "")):
        if not _obj(raw):
            continue
        t = E.ms(raw.get("at"))
        t = -math.inf if math.isnan(t) else t
        if best is None or t > best[0]:
            best = (t, raw, source, received)
    if best is None:
        return {"state": norm_state(None), "reported": False, "receivedAt": "", "source": ""}
    return {"state": norm_state(best[1]), "reported": True, "receivedAt": best[3], "source": best[2]}


# ---- views


def _command_names(item_id: str) -> dict[str, str]:
    return {c["verb"]: name for name, c in reg()["commands"].items() if c["item"] == item_id and c["verb"]}


def phone_view(d: dict | None, at: str) -> dict[str, Any]:
    cap = reg()["capability"]
    if not d:
        return {"paired": False, "online": False, "presence": "not paired", "capable": False, "deviceId": "", "name": "", "lastSeenAt": ""}
    return {"paired": True, "online": E.is_online(d, at), "presence": E.presence(d, at), "capable": cap in (d.get("capabilities") or []),
            "deviceId": d["deviceId"], "name": d.get("name") or "", "lastSeenAt": d.get("lastSeenAt") or ""}


def menu(device_id: str = "", at: str = "") -> dict[str, Any]:
    """Every item in the settings' order with its live state (engine menuRows, plus the rows that are switched off,
    marked `shown: false`). `stale` = the phone is not online, so the states are the last ones it reported."""
    r = reg()
    at = at or svc.now()
    d = svc.device_or_fail(device_id) if device_id else svc.default_device()
    s = settings()
    live = live_state(d)
    by_id = {row["id"]: row for row in live["state"]["items"]}
    phone = phone_view(d, at)
    items = []
    for row in s["items"]:
        df = r["items"].get(row["id"])
        if not df:
            continue  # a later option this console does not know yet: kept in the settings, not drawn
        st = by_id.get(row["id"]) or norm_item_state(None, row["id"])
        items.append({"id": df["id"], "kind": df["kind"], "icon": df["icon"], "label": df["onLabel"] if st["state"] == "on" else df["label"],
                      "name": df["label"], "shown": row["shown"], "state": st["state"], "since": st["since"], "file": st["file"],
                      "reason": st["reason"], "reasonLabel": (r["reasons"].get(st["reason"]) or {}).get("label", st["reason"]) if st["reason"] else "",
                      "caution": bool(st["reason"]) and _caution(st["reason"]), "enabled": st["state"] not in ("unavailable", "starting"),
                      "commands": _command_names(df["id"]), "excludes": list(df.get("excludes") or [])})
    return {"ok": True, "$axf": "overlay-menu-view@1", "at": at, "phone": phone, "reported": live["reported"], "stale": not phone["online"],
            "stateAt": live["state"]["at"], "receivedAt": live["receivedAt"], "source": live["source"], "open": live["state"]["open"],
            "items": items, "settings": s}


def capabilities(at: str = "") -> dict[str, Any]:
    """What the menu can and cannot do, in the contract's own words; `callRecord.statement` is the plain line."""
    r = reg()
    at = at or svc.now()
    s = settings()
    mode = s["callRecord"]["mode"]
    cr = r["callRecord"]
    statement = ("Call record records your own voice. The other person is recorded only while the call is on speakerphone, because the "
                 "microphone hears the speaker. On the earpiece, a headset or Bluetooth the other side is not recorded. Android gives no "
                 "app the call audio itself.")
    return {"ok": True, "$axf": "overlay-menu-capabilities@1", "at": at, "capability": r["capability"], "phone": phone_view(svc.default_device(), at),
            "callRecord": {"statement": statement, "mode": mode, "records": cr["modes"][mode]["records"], "cannot": cr["modes"][mode]["cannot"],
                           "modes": cr["modes"], "never": cr["never"]},
            "screenOff": "Background video, background audio and call record each run in a foreground service with a visible notification that "
                         "carries Stop. Android keeps the camera and the microphone available only while that service runs.",
            "bgAudio": {"engine": r["items"]["bg-audio"]["engine"], "micToo": s["bgAudio"]["micToo"],
                        "note": "Background audio is the Audio Output Recorder with its two-track mode: what the phone plays, and your mic with it "
                                "when \"Record my mic too\" is on."},
            "items": [{"id": d["id"], "label": d["label"], "kind": d["kind"], "foreground": d["foreground"], "excludes": d["excludes"],
                       "settings": d["settings"], "commands": _command_names(d["id"])} for d in r["items"].values()],
            "commands": {name: {"label": c["label"], "item": c["item"], "verb": c["verb"], "policy": c["policy"],
                                "arguments": {k: a["enum"] for k, a in c["arguments"].items()}} for name, c in r["commands"].items()},
            "reasons": r["reasons"], "voice": r["voice"]}


# ---- commands


def argument_errors(command: str, args: Any) -> list[dict[str, str]]:
    r = reg()
    c = r["commands"].get(command) if isinstance(command, str) else None
    if not c:
        return [_err("command", f"unknown command {command}: one of {', '.join(r['commands'])}")]
    if args is None:
        return []
    if not _obj(args):
        return [_err("arguments", "arguments must be an object")]
    out = []
    for k, v in args.items():
        if k in r["forbiddenArguments"]:
            out.append(_err(f"arguments.{k}", "the mic track is set on the phone and in Phone Connect settings, never by a command"))
        elif k not in c["arguments"]:
            out.append(_err(f"arguments.{k}", f"{command} takes no {k}"))
        elif v not in c["arguments"][k]["enum"]:
            out.append(_err(f"arguments.{k}", f"{k} must be one of {', '.join(c['arguments'][k]['enum'])}"))
    return out


def send(command: Any, arguments: Any, by: dict[str, Any], device_id: str = "", approval_id: str = "", at: str = "") -> dict[str, Any]:
    """Queue one overlay.* command for the paired phone on the phone-connect@1 queue, after the contract's own argument
    check. A recorder start (policy confirm) from Brett's own console is his confirm; from a session it needs an
    approvalId. Raises PhoneError: not_found (unknown command, phone without the menu), validation, unpaired, offline,
    confirmation_required."""
    r = reg()
    command = command if isinstance(command, str) else ""
    c = r["commands"].get(command)
    if not c:
        svc.fail("not_found", f'unknown command "{command}": one of {", ".join(r["commands"])}', {"commands": list(r["commands"])})
    errors = argument_errors(command, arguments)
    if errors:
        svc.fail("validation", "; ".join(e["message"] for e in errors), {"fields": [e["path"] for e in errors]})
    confirmed = ""
    if c["policy"] == "confirm" and not approval_id:
        if by.get("kind") != "person":
            svc.fail("confirmation_required", f"{command} turns on the phone's camera or microphone, so it needs Brett's confirm first: send the "
                     "approvalId of his approval, or he starts it himself from the console's Overlay menu screen or the phone's own menu")
        approval_id, confirmed = svc.new_id(), "person"
    try:
        out = svc.send(command, dict(arguments or {}), by, device_id, approval_id, at=at)
    except svc.PhoneError as e:
        if e.err.get("code") == "offline":
            raise svc.PhoneError({**e.err, "message": f"Phone offline: {e.err['message']} {c['label']} was not sent."}) from None
        raise
    return {**out, "item": c["item"], "verb": c["verb"], "policy": c["policy"], **({"confirmedBy": confirmed} if confirmed else {})}


# ---- routes


def _actor(request: Request) -> dict[str, Any]:
    from . import actor  # the plugin entry's caller check (late: the entry imports this module)
    return actor(request)


def _answer(fn: Any, *a: Any, **k: Any) -> Any:
    try:
        return fn(*a, **k)
    except svc.PhoneError as e:
        return JSONResponse({"ok": False, "error": e.err}, status_code=HTTP.get(e.err["code"], 400))


async def _body(request: Request) -> Any:
    try:
        return await request.json()
    except ValueError:
        return {}


def _device(request: Request) -> dict:
    """The paired phone behind a call, by its device token (`Authorization: Bearer tok_…` + `X-AXPP: axpp@1`)."""
    if (request.headers.get(E.LINK["header"]) or "") != E.LINK["protocol"]:
        svc.fail("invalid", f"send {E.LINK['header']}: {E.LINK['protocol']}")
    a = request.headers.get("authorization") or ""
    return svc.device_for(a[7:].strip() if a.lower().startswith("bearer ") else "")


@router.get("/overlay-menu")
def get_overlay_menu(deviceId: str = "") -> Any:
    """The phone overlay menu: mic mute, call record, background video and background audio with their live state."""
    return _answer(menu, deviceId)


@router.get("/overlay-menu/settings")
def get_overlay_menu_settings() -> Any:
    """The overlay menu settings: which items show and their order, call record mode, video camera and quality, record my mic too."""
    return _answer(settings_view)


@router.put("/overlay-menu/settings")
async def put_overlay_menu_settings(request: Request) -> Any:
    """Change overlay menu settings: item order and shown, callRecord.mode, bgVideo.camera, bgVideo.quality, bgAudio.micToo."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    patch = b["settings"] if isinstance(b.get("settings"), dict) else b
    who = _actor(request)

    def run() -> dict[str, Any]:
        save_settings(patch, who)
        return settings_view()
    return _answer(run)


@router.post("/overlay-menu/state")
async def post_overlay_menu_state(request: Request) -> Any:
    """The phone reports the overlay menu state; only a paired phone's device token is accepted."""
    b = await _body(request)
    return _answer(lambda: take_state(_device(request), b))


@router.post("/overlay-menu/command")
async def post_overlay_menu_command(request: Request) -> Any:
    """Send one overlay menu command to the paired phone: open the menu, mute or unmute the mic, start or stop call record, background video or background audio."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    who = _actor(request)
    wait = b.get("wait") if isinstance(b.get("wait"), (int, float)) and not isinstance(b.get("wait"), bool) else 0

    def run() -> dict[str, Any]:
        out = send(b.get("command"), b.get("arguments") if "arguments" in b else None, who, str(b.get("deviceId") or ""), str(b.get("approvalId") or ""))
        if wait > 0:
            out["command"] = svc.command_view(svc._wait(out["id"], min(float(wait), WAIT_MAX_S)))
        return out
    try:
        return await run_in_threadpool(run)
    except svc.PhoneError as e:
        return JSONResponse({"ok": False, "error": e.err}, status_code=HTTP.get(e.err["code"], 400))


@router.get("/overlay-menu/capabilities")
def get_overlay_menu_capabilities() -> Any:
    """What the overlay menu can do, and plainly what call record records: your voice, the other side only on speaker."""
    return _answer(capabilities)


# The phone's own addresses (no console token). Registered without decorators on purpose: they are not console
# commands, and the same report is already declared above for the command registry.

async def device_post_state(request: Request) -> Any:
    b = await _body(request)
    return _answer(lambda: take_state(_device(request), b))


def device_get_settings(request: Request) -> Any:
    def run() -> dict[str, Any]:
        _device(request)
        return {"ok": True, "$axf": SETTINGS_TAG, "settings": settings(), "flat": flat_settings(settings())}
    return _answer(run)


device_router.add_api_route("/overlay-menu/state", device_post_state, methods=["POST"])
device_router.add_api_route("/overlay-menu/settings", device_get_settings, methods=["GET"])
