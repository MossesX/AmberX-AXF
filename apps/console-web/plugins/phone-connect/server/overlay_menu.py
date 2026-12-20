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
  GET  overlay-menu/notifications   the Notifications row at the top of the menu: the list, newest first, with the
                                    count not seen yet, each one's time in Eastern, its text and its own buttons
  POST overlay-menu/notifications/seen {ids?}        mark some (or all) seen: the badge count goes down
  POST overlay-menu/notifications/{id}/dismiss       take one off the list
  POST overlay-menu/notifications/clear              take every one off that is not still waiting for an answer
  GET  overlay-menu/look            the overlay's own look and feel (overlay-look@1): every setting with its value, the
                                    catalog the settings dialog draws from, the presets
  PUT  overlay-menu/look            change some of them (nested object, `look.shape` or the flat full key); the rest stay
  POST overlay-menu/look/reset {group?}              back to the defaults: everything, or one group
  GET  overlay-menu/look/presets    the presets: the built-in ones and the saved ones
  POST overlay-menu/look/presets {name}              save the look as it is now under a name
  POST overlay-menu/look/presets/{id}/apply          load a preset
  POST overlay-menu/look/presets/{id}/delete         remove a saved preset (a built-in one stays)
  PUT  overlay-menu/bubble {shown}  show or hide the bubble on the phone (a hidden bubble comes back without
                                    force-stopping the app)

Device routes (the plugin's device_router, /api/plugins/phone-connect/device/…: the address a phone reaches with only
its device token):
  POST overlay-menu/state           the same report
  GET  overlay-menu/settings        the settings the phone's menu draws from, with `overlay`: the overlay's look and feel,
                                    and `flat`: every one of them as the flat `phoneConnect.*` keys the app stores
  GET  overlay-menu/notifications · POST …/seen · POST …/{id}/dismiss · POST …/clear    the same list for the phone's menu
  POST overlay-menu/notifications/{id}/act {button, by: {kind: person, tap}}   Brett's tap on a notification's button
                                    in the phone's own menu (a custom or alert one; approvals and vetoes are decided
                                    on the phone's approval prompt or through the hub, never here)

Notifications (Brett, Dec 19 2026: "the notifications needs to be at the top. And with the badge, when I click it, it
expands down, listing all the notifications … I need to be able to select right from the overlay"): the list is the
pop-ups (popup@1, popups.py: every notification, approval, veto and question the phone was sent is one). Nothing here
answers one from the console: its buttons are answered through the pop-up's own answer route with Brett's own tap
(personOnly), approvals and vetoes through the hub. `seenAt` / `dismissedAt` are kept on the pop-up's own record.

Commands ride the existing phone-connect@1 queue (service.send): `register()` adds the overlay.* commands and the
capability `overlay-menu@1` to the link's tables from the snapshot, so every dispatch check applies unchanged: the
phone must be paired, report the capability and be online (`offline`: "Phone offline: …"), and a recorder start is
policy `confirm`. A confirm from Brett's own signed-in console is the press itself; a session (token, MCP, CLI, voice)
needs an `approvalId` and is answered `confirmation_required` without one. The mic track is a setting, never an
argument (`mic`, `micToo` are refused).

Data (data-store@1 namespace `phone`, rows on axf-data: services/axf-data/tables.py):
  overlay-menu/settings.json           phone_overlay_settings   the settings, one row; the overlay's look and feel
                                                                (`overlay`), its saved presets (`overlayPresets`) and the
                                                                preset last loaded (`overlayPreset`) ride in the same row
  overlay-menu/state/<deviceId>.json   phone_overlay_state      the last state each phone reported, one row per phone
The live state is the newer of that row and the phone's `capabilityState["overlay-menu@1"]` (hello and results).

The overlay's look and feel (Brett, Dec 19 2026: "I want to hold down the overlay, I want it to open a settings. Where I
can configure everything from its look to its colors to its animations, everything, tons of settings for the overlay"):
holding the overlay opens the Overlay settings dialog; a short press still drops the menu down. Every setting is one
row of LOOK below (`phoneConnect.overlay.<group>.<name>`, groups look / colors / position / animations / behavior), a
colour is a theme token name (it follows light and dark) or a #rrggbb of his own, and the phone reads them all with its
settings. Which quick tools show and their order stays `phoneConnect.overlayMenu.items`.

Reaching the phone (Brett, Dec 20 2026: "None of the overlay settings do anything."): the app stores only flat
`phoneConnect.*` keys, so every answer that carries settings to it has `flat` (`phone_flat()`: the menu settings, every
look setting as `phoneConnect.overlay.<group>.<name>` and the bubble switch `phoneConnect.overlayMenu.bubble`). A save
(menu settings, look, reset, a preset loaded, the bubble switch) pushes `overlay.settings.sync` to the paired phone
(held for a phone that is only idle, one at a time), and the app pulls GET device/overlay-menu/settings on it and each
time its link comes up. The bubble switch also sends `overlay.bubble.show` / `overlay.bubble.hide`. A phone reports in
its state report (`overlay.notYet`) the look settings it cannot draw natively yet; the dialog says so on those rows.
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
from . import popups as PO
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
    for name, c in PUSH_COMMANDS.items():
        E.COMMANDS.setdefault(name, {"label": c["label"], "policy": "allow", "capability": cap, "wire": name, "ttl": PUSH_TTL, "required": [], "arguments": {}})
        E.FORBIDDEN_ARGUMENTS.setdefault(name, list(REG["forbiddenArguments"]))
    return True


# Commands the console pushes by itself (not overlay-menu@1 contract commands, so not sent through POST …/command):
SYNC = "overlay.settings.sync"
PUSH_COMMANDS = {
    SYNC: {"label": "Send the overlay settings to the phone"},
    "overlay.bubble.show": {"label": "Show the Phone Connect bubble"},
    "overlay.bubble.hide": {"label": "Hide the Phone Connect bubble"},
}
PUSH_TTL = 120
BUBBLE_KEY, BUBBLE_ROW = "phoneConnect.overlayMenu.bubble", "bubble"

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


def _set_path(o: dict, path: str, value: Any) -> dict:
    keys = path.split(".")
    cur = o
    for k in keys[:-1]:
        if not _obj(cur.get(k)):
            cur[k] = {}
        cur = cur[k]
    cur[keys[-1]] = value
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
    # Build the nested object generically from the catalog (engine normSettings): one row → one leaf at its path.
    out: dict[str, Any] = {"items": items}
    for key, s in r["settings"].items():
        if s["type"] == "items":
            continue
        _set_path(out, s["path"], pick(s["path"]))
    return out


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
        S._pd().write_json(SETTINGS_FILE, {"$axf": SETTINGS_TAG, **new, **_look_rows(), "updatedAt": at, "updatedBy": str(by.get("who") or "")[:160]})
    S.log({"at": at, "op": "overlay-menu.settings", "ok": True, "from": by})
    return new


def settings_view() -> dict[str, Any]:
    r = reg()
    s = settings()
    return {"ok": True, "$axf": SETTINGS_TAG, "prefix": r["settingsPrefix"], "settings": s, "flat": flat_settings(s),
            "catalog": r["settings"], "items": {iid: {k: d[k] for k in ("id", "label", "kind", "icon")} for iid, d in r["items"].items()},
            "callRecord": r["callRecord"], "bubble": bubble_shown(), "phone": phone_sync()}


# ---- the overlay itself: its look and feel (overlay-look@1), what the Overlay settings dialog changes

LOOK_TAG = "overlay-look@1"
LOOK_PREFIX = "phoneConnect.overlay"
LOOK_KEY, PRESETS_KEY, PRESET_KEY = "overlay", "overlayPresets", "overlayPreset"  # keys of the settings row
LOOK_GROUPS = [
    {"id": "look", "label": "Look", "icon": "eye"}, {"id": "colors", "label": "Colors", "icon": "palette"},
    {"id": "position", "label": "Position", "icon": "move"}, {"id": "animations", "label": "Animations", "icon": "zap"},
    {"id": "behavior", "label": "Behavior", "icon": "sliders"}]
COLOR_TOKENS = ["bg", "surface", "text", "muted", "border", "accent", "accent-soft", "accent-text", "success", "warning", "danger", "info"]
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
WORD = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
PRESET_NAME_MAX = 40
PRESETS_MAX = 24  # saved presets


def _e(label: str, values: list[str], default: str, level: str = "basic", hint: str = "") -> dict[str, Any]:
    return {"type": "enum", "label": label, "values": values, "default": default, "level": level, "hint": hint}


def _b(label: str, default: bool, level: str = "basic", hint: str = "") -> dict[str, Any]:
    return {"type": "boolean", "label": label, "default": default, "level": level, "hint": hint}


def _n(label: str, lo: int, hi: int, step: int, default: int, unit: str, level: str = "basic", hint: str = "") -> dict[str, Any]:
    return {"type": "number", "label": label, "min": lo, "max": hi, "step": step, "default": default, "unit": unit, "level": level, "hint": hint}


def _c(label: str, default: str, level: str = "basic", hint: str = "") -> dict[str, Any]:
    return {"type": "color", "label": label, "tokens": COLOR_TOKENS, "default": default, "level": level, "hint": hint}


_MOVES = ["slide", "fade", "scale", "bounce", "none"]
LOOK: dict[str, dict[str, Any]] = {
    # look
    "look.shape": _e("Shape", ["bubble", "bar", "pill"], "bubble", "simple", "A round bubble, a bar along an edge, or a pill."),
    "look.size": _e("Size", ["small", "medium", "large", "huge"], "medium", "simple"),
    "look.icon": _e("Icon", ["smartphone", "bell", "mic", "eye", "play", "layers", "list", "star", "zap", "circle"], "smartphone"),
    "look.showLabel": _b("Show a label next to the icon", False, hint="On a bar or a pill."),
    "look.opacity": _n("Opacity", 20, 100, 5, 90, "%", "simple"),
    "look.rounding": _e("Corner rounding", ["square", "soft", "round", "full"], "full"),
    "look.background": _e("Background style", ["solid", "glass", "gradient", "outline"], "solid"),
    "look.blur": _n("Blur behind it", 0, 30, 1, 0, " dp", hint="Used by the glass background."),
    "look.border": _e("Border", ["none", "thin", "thick"], "thin"),
    "look.shadow": _e("Shadow", ["none", "soft", "strong"], "soft"),
    "look.mode": _e("Light or dark", ["system", "light", "dark"], "system", "simple", "System follows the phone."),
    "look.skin": {"type": "word", "label": "Theme / skin", "default": "app", "level": "developer",
                  "hint": "app = the look the Phone Connect app has from axHub; or the id of a skin."},
    "look.menuWidth": _e("Drop-down width", ["compact", "regular", "wide", "full"], "regular"),
    "look.menuDensity": _e("Drop-down row height", ["compact", "comfortable", "roomy"], "comfortable"),
    # colors
    "colors.background": _c("Overlay background", "accent", "simple"),
    "colors.icon": _c("Overlay icon and text", "accent-text", "simple"),
    "colors.border": _c("Overlay border", "border"),
    "colors.badge": _c("Badge", "danger"),
    "colors.badgeText": _c("Badge number", "bg"),
    "colors.recordingDot": _c("Recording dot", "danger"),
    "colors.menuBackground": _c("Drop-down background", "surface"),
    "colors.menuText": _c("Drop-down text", "text"),
    "colors.menuMuted": _c("Drop-down small text", "muted"),
    "colors.menuBorder": _c("Drop-down lines", "border"),
    "colors.button": _c("Buttons", "accent"),
    "colors.buttonText": _c("Button text", "accent-text"),
    "colors.accent": _c("Accent (what is on)", "accent"),
    # position
    "position.anchor": _e("Where it sits", ["top-left", "top", "top-right", "left", "right", "bottom-left", "bottom", "bottom-right"], "right", "simple"),
    "position.margin": _e("Gap from the edge", ["none", "small", "medium", "large"], "small"),
    "position.snap": _b("Snap to the edges", True, "simple"),
    "position.perOrientation": _b("Remember a place for portrait and one for landscape", True),
    "position.drag": _b("Drag it to move it", True, "simple"),
    "position.menuSide": _e("Side the drop-down opens", ["auto", "below", "above", "left", "right"], "auto"),
    "position.avoidKeyboard": _b("Move out of the keyboard's way", True, "developer"),
    # animations
    "animations.enabled": _b("Animations", True, "simple", "Off: everything appears at once."),
    "animations.open": _e("Opening", _MOVES, "slide"),
    "animations.close": _e("Closing", _MOVES, "fade"),
    "animations.speed": _e("Speed", ["slow", "normal", "fast"], "normal", "simple"),
    "animations.bounce": _b("Bounce when it lands on an edge", False),
    "animations.badgePulse": _b("Pulse the badge on a new notification", True),
    "animations.recordingPulse": _b("Pulse the recording dot", True),
    "animations.reduceMotion": _b("Follow the phone's reduce-motion setting", True, "developer"),
    # behavior
    "behavior.startAs": _e("Starts", ["collapsed", "expanded"], "collapsed", "simple"),
    "behavior.autoHide": _e("When idle", ["off", "fade", "hide"], "fade", "simple", "Fade it, hide it, or leave it."),
    "behavior.idleAfter": _e("Idle after", ["3s", "5s", "10s", "30s", "1m"], "5s"),
    "behavior.idleOpacity": _n("Opacity when faded", 10, 100, 5, 40, "%"),
    "behavior.tapAction": _e("A tap", ["menu", "notifications", "mute-mic", "none"], "menu", hint="menu = drop the menu down."),
    "behavior.longPressAction": _e("A long press", ["settings", "menu", "mute-mic", "none"], "settings", hint="settings = this dialog."),
    "behavior.longPressMs": _n("Hold for", 300, 1500, 50, 500, " ms"),
    "behavior.haptics": _b("Vibrate on a tap and a long press", True, "simple"),
    "behavior.recordingDot": _b("Show the recording dot", True, "simple"),
    "behavior.showNotifications": _b("Notifications row in the drop-down", True, "simple"),
    "behavior.closeOnOutsideTap": _b("A tap outside closes the drop-down", True),
    "behavior.hideInFullscreen": _b("Hide in full-screen apps", False, "developer"),
}
for _rel, _d in LOOK.items():
    _d.update(path=_rel, group=_rel.split(".")[0], key=f"{LOOK_PREFIX}.{_rel}")
LOOK_DEFAULTS: dict[str, Any] = {rel: d["default"] for rel, d in LOOK.items()}

# Built-in presets. scope `all` = the whole look (what a preset does not name is the default); `colors` = only the colours.
BUILTIN_PRESETS: list[dict[str, Any]] = [
    {"id": "default", "label": "Default", "scope": "all", "values": {}},
    {"id": "glass-pill", "label": "Glass pill", "scope": "all", "values": {
        "look.shape": "pill", "look.background": "glass", "look.blur": 16, "look.opacity": 80, "look.shadow": "strong", "look.showLabel": True,
        "colors.background": "surface", "colors.icon": "text", "animations.open": "scale", "animations.close": "scale"}},
    {"id": "edge-bar", "label": "Edge bar", "scope": "all", "values": {
        "look.shape": "bar", "look.size": "small", "look.rounding": "soft", "look.shadow": "none", "position.anchor": "top", "position.margin": "none",
        "position.menuSide": "below", "look.menuWidth": "full", "behavior.autoHide": "off"}},
    {"id": "quiet", "label": "Quiet", "scope": "all", "values": {
        "look.size": "small", "look.opacity": 60, "look.background": "outline", "look.shadow": "none", "colors.background": "surface", "colors.icon": "muted",
        "animations.enabled": False, "animations.badgePulse": False, "animations.recordingPulse": False, "behavior.haptics": False, "behavior.idleOpacity": 20,
        "behavior.idleAfter": "3s"}},
    {"id": "loud", "label": "Loud", "scope": "all", "values": {
        "look.size": "huge", "look.opacity": 100, "look.shadow": "strong", "look.border": "thick", "colors.background": "danger", "colors.icon": "bg",
        "colors.badge": "warning", "animations.open": "bounce", "animations.bounce": True, "behavior.autoHide": "off"}},
    {"id": "colors-theme", "label": "Theme accent", "scope": "colors", "values": {rel: d["default"] for rel, d in LOOK.items() if d["group"] == "colors"}},
    {"id": "colors-mono", "label": "Mono", "scope": "colors", "values": {
        "colors.background": "surface", "colors.icon": "text", "colors.border": "border", "colors.badge": "text", "colors.badgeText": "bg",
        "colors.recordingDot": "danger", "colors.menuBackground": "bg", "colors.menuText": "text", "colors.menuMuted": "muted", "colors.menuBorder": "border",
        "colors.button": "text", "colors.buttonText": "bg", "colors.accent": "text"}},
    {"id": "colors-contrast", "label": "High contrast", "scope": "colors", "values": {
        "colors.background": "text", "colors.icon": "bg", "colors.border": "text", "colors.badge": "danger", "colors.badgeText": "bg",
        "colors.recordingDot": "danger", "colors.menuBackground": "bg", "colors.menuText": "text", "colors.menuMuted": "text", "colors.menuBorder": "text",
        "colors.button": "text", "colors.buttonText": "bg", "colors.accent": "accent"}},
    {"id": "colors-signal", "label": "Signal", "scope": "colors", "values": {
        "colors.background": "success", "colors.icon": "bg", "colors.badge": "warning", "colors.badgeText": "text", "colors.button": "success",
        "colors.buttonText": "bg", "colors.accent": "success"}},
]


def _look_value_error(d: dict[str, Any], v: Any) -> str:
    """Why a value does not fit its setting; empty when it does."""
    t = d["type"]
    if t == "boolean":
        return "" if isinstance(v, bool) else "must be true or false"
    if t == "enum":
        return "" if isinstance(v, str) and v in d["values"] else f"must be one of {', '.join(d['values'])}"
    if t == "number":
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not d["min"] <= v <= d["max"]:
            return f"must be a number from {d['min']} to {d['max']}"
        return "" if (v - d["min"]) % d["step"] == 0 else f"moves in steps of {d['step']}"
    if t == "color":
        return "" if isinstance(v, str) and (v in d["tokens"] or HEX_COLOR.match(v)) else f"must be a theme colour ({', '.join(d['tokens'])}) or #rrggbb"
    return "" if isinstance(v, str) and WORD.match(v) else "must be a short id (letters, digits, . _ -)"


def look_flatten(raw: Any) -> tuple[dict[str, Any], list[str]]:
    """({`look.shape`: value …}, the keys that are no setting) from a nested object, `group.name` keys or the flat full
    keys (`phoneConnect.overlay.look.shape`); the more exact spelling wins."""
    out: dict[str, Any] = {}
    unknown: list[str] = []
    if not _obj(raw):
        return out, unknown
    for k, v in raw.items():
        if k in LOOK_DEFAULTS or (isinstance(k, str) and k.startswith(LOOK_PREFIX + ".")):
            continue
        if _obj(v) and any(g["id"] == k for g in LOOK_GROUPS):
            for name, val in v.items():
                if f"{k}.{name}" in LOOK:
                    out[f"{k}.{name}"] = val
                else:
                    unknown.append(f"{k}.{name}")
        else:
            unknown.append(str(k))
    for k, v in raw.items():
        if k in LOOK:
            out[k] = v
    for k, v in raw.items():
        if isinstance(k, str) and k.startswith(LOOK_PREFIX + "."):
            rel = k[len(LOOK_PREFIX) + 1:]
            if rel in LOOK:
                out[rel] = v
            else:
                unknown.append(k)
    return out, unknown


def look_errors(raw: Any) -> list[dict[str, str]]:
    """Errors in a look patch. Strict: a key that is no setting is said, so a mistyped command is told."""
    if not _obj(raw):
        return [_err("", "the overlay settings must be an object")]
    flat, unknown = look_flatten(raw)
    out = [_err(k, f"{k} is not an overlay setting") for k in unknown]
    for rel, v in flat.items():
        why = _look_value_error(LOOK[rel], v)
        if why:
            out.append(_err(rel, f"{rel} {why}"))
    return out


def norm_look(raw: Any) -> dict[str, Any]:
    """Every look setting, flat by `group.name`: the stored value where it still fits, else the default."""
    flat, _ = look_flatten(raw)
    return {rel: flat[rel] if rel in flat and not _look_value_error(d, flat[rel]) else d["default"] for rel, d in LOOK.items()}


def look_nested(flat: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for rel, v in flat.items():
        _set_path(out, rel, v)
    return out


def _settings_doc() -> dict[str, Any]:
    doc = S._pd().read_json(SETTINGS_FILE, {})
    return doc if _obj(doc) else {}


def _look_rows() -> dict[str, Any]:
    """The look's keys of the settings row as they are stored now (a menu-settings save keeps them)."""
    doc = _settings_doc()
    return {k: doc[k] for k in (LOOK_KEY, PRESETS_KEY, PRESET_KEY, BUBBLE_ROW) if k in doc}


def look() -> dict[str, Any]:
    """The overlay's look and feel, flat by `group.name`."""
    return norm_look(_settings_doc().get(LOOK_KEY))


def _saved_presets(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    rows = doc.get(PRESETS_KEY)
    out: dict[str, dict[str, Any]] = {}
    for pid, row in (rows.items() if _obj(rows) else []):
        if isinstance(pid, str) and WORD.match(pid) and _obj(row) and _obj(row.get("values")):
            out[pid] = {"id": pid, "label": str(row.get("label") or pid)[:PRESET_NAME_MAX], "scope": "all", "values": norm_look(row["values"]),
                        "savedAt": _stamp(row.get("savedAt")), "builtin": False}
    return out


def presets() -> list[dict[str, Any]]:
    """Every preset: the built-in ones, then the saved ones (oldest first)."""
    saved = sorted(_saved_presets(_settings_doc()).values(), key=lambda p: (p["savedAt"], p["id"]))
    return [{**p, "values": dict(p["values"]), "savedAt": "", "builtin": True} for p in BUILTIN_PRESETS] + saved


def _write_look(doc: dict[str, Any], flat: dict[str, Any], preset: str, by: dict[str, Any], at: str, op: str, **more: Any) -> None:
    S._pd().write_json(SETTINGS_FILE, {"$axf": SETTINGS_TAG, **doc, LOOK_KEY: look_nested(flat), PRESET_KEY: preset, "updatedAt": at,
                                       "updatedBy": str(by.get("who") or "")[:160]})
    S.log({"at": at, "op": op, "ok": True, "from": by, **more})


def look_view() -> dict[str, Any]:
    """What the Overlay settings dialog draws from: every value, the catalog (label, type, values, default, level,
    group), the groups in order, the presets and the one loaded last (empty once a setting was changed by hand)."""
    doc = _settings_doc()
    flat = norm_look(doc.get(LOOK_KEY))
    preset = doc.get(PRESET_KEY) if isinstance(doc.get(PRESET_KEY), str) else ""
    return {"ok": True, "$axf": LOOK_TAG, "prefix": LOOK_PREFIX, "settings": look_nested(flat), "flat": {f"{LOOK_PREFIX}.{rel}": v for rel, v in flat.items()},
            "catalog": {d["key"]: d for d in LOOK.values()}, "groups": LOOK_GROUPS, "colorTokens": COLOR_TOKENS, "presets": presets(), "preset": preset,
            "changed": sorted(rel for rel, v in flat.items() if v != LOOK_DEFAULTS[rel]), "updatedAt": _stamp(doc.get("updatedAt")),
            "bubble": bubble_shown(), "phone": phone_sync()}


def save_look(patch: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Change the look settings the patch names and keep the rest. Raises `validation` on a bad value or an unknown key."""
    at = at or svc.now()
    errors = look_errors(patch)
    flat, _ = look_flatten(patch)
    if not errors and not flat:
        errors = [_err("", "name at least one overlay setting, e.g. {\"look.shape\": \"pill\"}")]
    if errors:
        svc.fail("validation", "; ".join(e["message"] for e in errors[:8]), {"fields": [e["path"] for e in errors]})
    with S.LOCK:
        doc = _settings_doc()
        _write_look(doc, {**norm_look(doc.get(LOOK_KEY)), **flat}, "", by, at, "overlay-menu.look", keys=sorted(flat))
    return {**look_view(), "pushed": push(by, at)}


def reset_look(group: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Reset to default: every look setting, or the ones of one group. Saved presets stay."""
    at = at or svc.now()
    group = group if isinstance(group, str) else ""
    if group and not any(g["id"] == group for g in LOOK_GROUPS):
        svc.fail("validation", f"group must be one of {', '.join(g['id'] for g in LOOK_GROUPS)} (leave it out for everything)", {"fields": ["group"]})
    with S.LOCK:
        doc = _settings_doc()
        cur = norm_look(doc.get(LOOK_KEY))
        _write_look(doc, {rel: LOOK_DEFAULTS[rel] if not group or LOOK[rel]["group"] == group else v for rel, v in cur.items()},
                    "" if group else "default", by, at, "overlay-menu.look.reset", group=group)
    return {**look_view(), "reset": group or "all", "pushed": push(by, at)}


def _preset_id(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:PRESET_NAME_MAX]


def save_preset(name: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Save the look as it is now under a name; the same name again replaces that preset."""
    at = at or svc.now()
    label = " ".join(name.split())[:PRESET_NAME_MAX] if isinstance(name, str) else ""
    pid = _preset_id(label)
    if not pid:
        svc.fail("validation", "a preset needs a name", {"fields": ["name"]})
    if any(p["id"] == pid for p in BUILTIN_PRESETS):
        svc.fail("validation", f'"{label}" is a built-in preset: pick another name', {"fields": ["name"]})
    with S.LOCK:
        doc = _settings_doc()
        saved = _saved_presets(doc)
        if pid not in saved and len(saved) >= PRESETS_MAX:
            svc.fail("validation", f"at most {PRESETS_MAX} saved presets: delete one first", {"fields": ["name"]})
        flat = norm_look(doc.get(LOOK_KEY))
        rows = {k: {"label": p["label"], "values": look_nested(p["values"]), "savedAt": p["savedAt"]} for k, p in saved.items()}
        rows[pid] = {"label": label, "values": look_nested(flat), "savedAt": at}
        _write_look({**doc, PRESETS_KEY: rows}, flat, pid, by, at, "overlay-menu.look.preset.save", name=pid)
    return {**look_view(), "saved": pid}


def _preset(pid: str) -> dict[str, Any]:
    p = next((p for p in presets() if p["id"] == pid), None)
    if not p:
        svc.fail("not_found", f'no preset "{pid}": one of {", ".join(p["id"] for p in presets())}', {"presets": [p["id"] for p in presets()]})
    return p  # type: ignore[return-value]


def apply_preset(pid: str, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Load a preset: a whole-look one replaces every setting, a colours one only the colours."""
    at = at or svc.now()
    with S.LOCK:
        p = _preset(pid)
        doc = _settings_doc()
        flat = {**norm_look(doc.get(LOOK_KEY)), **p["values"]} if p["scope"] == "colors" else norm_look(p["values"])
        _write_look(doc, flat, pid, by, at, "overlay-menu.look.preset.apply", name=pid)
    return {**look_view(), "applied": pid, "pushed": push(by, at)}


def delete_preset(pid: str, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Remove a saved preset. The look itself stays as it is; a built-in preset cannot be removed."""
    at = at or svc.now()
    with S.LOCK:
        p = _preset(pid)
        if p["builtin"]:
            svc.fail("denied", f'"{p["label"]}" is a built-in preset: it stays')
        doc = _settings_doc()
        rows = {k: v for k, v in (doc.get(PRESETS_KEY) or {}).items() if k != pid}
        preset = doc.get(PRESET_KEY) if isinstance(doc.get(PRESET_KEY), str) and doc.get(PRESET_KEY) != pid else ""
        _write_look({**doc, PRESETS_KEY: rows}, norm_look(doc.get(LOOK_KEY)), preset, by, at, "overlay-menu.look.preset.delete", name=pid)
    return {**look_view(), "deleted": pid}


# ---- reaching the phone: the flat keys it stores, the push, the bubble switch


def bubble_shown() -> bool:
    """The console's Show bubble switch (default on)."""
    v = _settings_doc().get(BUBBLE_ROW)
    return v if isinstance(v, bool) else True


def phone_flat() -> dict[str, Any]:
    """Everything the phone stores, as its flat `phoneConnect.*` keys: the menu settings, every look setting and the
    bubble switch. What OverlayMenuPrefs.applySettings takes as it is."""
    out = flat_settings(settings())
    out.update({f"{LOOK_PREFIX}.{rel}": v for rel, v in look().items()})
    out[BUBBLE_KEY] = bubble_shown()
    return out


def phone_sync() -> dict[str, Any]:
    """What the paired phone said it cannot draw natively yet (from its last state report), and when it reported."""
    d = svc.default_device()
    row = S._pd().read_json(_state_file(d["deviceId"]), None) if d else None
    ov = row.get("overlay") if _obj(row) and _obj(row.get("overlay")) else {}
    not_yet = [k for k in ov.get("notYet") or [] if isinstance(k, str) and k in LOOK]
    return {"paired": bool(d), "notYet": not_yet, "reportedAt": _stamp((row or {}).get("receivedAt")) if _obj(row) else ""}


def push(by: dict[str, Any], at: str = "", command: str = SYNC) -> dict[str, Any]:
    """Tell the paired phone its settings changed (`overlay.settings.sync`: it pulls them), or show / hide its bubble.
    Never raises: a phone that is not paired, lacks the menu or is away pulls the settings when its link comes up.
    A sync already waiting for the phone is not queued twice."""
    d = svc.default_device()
    if not d:
        return {"sent": False, "why": "no phone is paired"}
    if REG is None or REG["capability"] not in (d.get("capabilities") or []):
        return {"sent": False, "why": f"{d.get('name') or 'the phone'} has no overlay menu: install the current Phone Connect"}
    if command == SYNC:
        waiting = next((c for c in S.commands(d["deviceId"], limit=100, open_only=True) if c.get("command") == SYNC and c.get("status") == "queued"), None)
        if waiting:
            return {"sent": True, "id": waiting["id"], "already": True}
    try:
        out = svc.send(command, {}, by, d["deviceId"], at=at, hold=True)
    except svc.PhoneError as e:
        return {"sent": False, "why": e.err.get("message", ""), "code": e.err.get("code", "")}
    return {"sent": True, "id": out["id"], **({"held": True} if out.get("held") else {})}


def set_bubble(shown: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """The Show bubble switch: saved (the phone reads it with its settings) and sent to the phone at once."""
    at = at or svc.now()
    if not isinstance(shown, bool):
        svc.fail("validation", "shown must be true (show the bubble) or false (hide it)", {"fields": ["shown"]})
    with S.LOCK:
        doc = _settings_doc()
        S._pd().write_json(SETTINGS_FILE, {"$axf": SETTINGS_TAG, **doc, BUBBLE_ROW: shown, "updatedAt": at, "updatedBy": str(by.get("who") or "")[:160]})
    S.log({"at": at, "op": "overlay-menu.bubble", "ok": True, "shown": shown, "from": by})
    return {"ok": True, "$axf": "overlay-bubble@1", "shown": shown, "pushed": push(by, at, "overlay.bubble.show" if shown else "overlay.bubble.hide")}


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
    ov = body.get("overlay") if _obj(body) and _obj(body.get("overlay")) else {}
    not_yet = sorted({k for k in (ov.get("notYet") if isinstance(ov.get("notYet"), list) else []) if isinstance(k, str) and k in LOOK})
    with S.LOCK:
        S._pd().write_json(_state_file(d["deviceId"]), {**st, "deviceId": d["deviceId"], "receivedAt": at, "overlay": {"notYet": not_yet}})
        S.save_device(E.seen(S.device(d["deviceId"]) or d, at, {reg()["capability"]: st}))
    return {"ok": True, "at": at, "state": st, "settings": settings(), "overlay": look_nested(look()), "flat": phone_flat(), "notifications": notes_row(at)}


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
            "notifications": notes_row(at), "items": items, "settings": s, "bubble": bubble_shown()}


def capabilities(at: str = "") -> dict[str, Any]:
    """What the menu can and cannot do, in the contract's own words; `callRecord.statement` is the plain line."""
    r = reg()
    at = at or svc.now()
    s = settings()
    mode = s["callRecord"]["mode"]
    cr = r["callRecord"]
    statement = ("Record call captures both sides with no outside app: our own AmberX call-capture helper on the phone hears the far side "
                 "and merges it with your microphone into one file, no Cube ACR and no Samsung recorder. Turn the helper on on the phone; "
                 "the speaker-mic fallback records the other side only on speakerphone. The file is ours and lands in Media Drop.")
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


# ---- notifications: the row at the top of the menu

NOTES_TAG = "overlay-menu-notifications@1"
NOTES_ROW = {"id": "notifications", "label": "Notifications", "icon": "bell", "position": "top"}
NOTES_LIMIT = 50  # how many the list shows
NOTES_READ = 500  # how many of the newest are counted
NOTES_LINE = 140  # a collapsed row is one line
NOTES_ZONE = "America/New_York"
WAITS = ("approval", "veto", "custom")  # open ones of these still need Brett's answer: never dismissed or cleared away


def eastern(stamp: Any) -> str:
    """An ISO time as Brett reads it: Eastern, `Dec 19, 3:42 PM ET`."""
    t = E.ms(stamp)
    if math.isnan(t):
        return ""
    from datetime import datetime, timedelta, timezone
    try:
        from zoneinfo import ZoneInfo
        d = datetime.fromtimestamp(t / 1000, ZoneInfo(NOTES_ZONE))
    except Exception:  # noqa: BLE001 — a server without the zone data still says the hour (standard time)
        d = datetime.fromtimestamp(t / 1000, timezone(timedelta(hours=-5)))
    return f"{d.strftime('%b')} {d.day}, {d.hour % 12 or 12}:{d.minute:02d} {'AM' if d.hour < 12 else 'PM'} ET"


def _outcome(p: dict[str, Any]) -> str:
    """What became of a notification that is no longer open, in one line."""
    a = p.get("answer") or {}
    label = next((b["label"] for b in p.get("buttons") or [] if b["id"] == a.get("button")), a.get("button") or "")
    if p["state"] == "cancelled":
        return "Decided somewhere else, or its countdown ran." if p.get("gone") else "Taken back: nothing to answer any more."
    if p["kind"] == "veto" and p["state"] == "expired":
        return "The countdown ended: axHub ran it."
    if a.get("relay"):
        return f"{label}: axHub took it."
    if p["state"] == "expired":
        return "Closed by itself." if p["kind"] == "alert" else "No answer in time."
    if a.get("how") == "timeout":
        return f'No answer in time: "{label}" was used.'
    return f"{label}." if a else ""


def note_view(p: dict[str, Any], at: str) -> dict[str, Any]:
    """One notification as the menu draws it (from a pop-up's view): collapsed it is `line`; expanded, `text` and
    `details`; `buttons` are its own actions while it is open. `decides`: `hub` = an approval or veto (the tap goes
    through the hub), `tap` = the tap itself is the answer."""
    is_open = p["state"] == "open"
    kind = p["kind"]
    a = p.get("answer") or {}
    alert = p.get("alert") if isinstance(p.get("alert"), dict) else {}
    v: dict[str, Any] = {
        "id": p["id"], "kind": kind, "title": p["title"], "line": " ".join(str(p["title"]).split())[:NOTES_LINE], "text": p.get("message") or "",
        "details": p.get("details") or "", "at": p["at"], "time": eastern(p["at"]), "state": p["state"], "open": is_open,
        "waiting": is_open and kind in WAITS, "seen": bool(p.get("seenAt")) or a.get("how") == "tap", "seenAt": p.get("seenAt") or "",
        "buttons": [dict(b) for b in p.get("buttons") or []] if is_open else [], "decides": "hub" if kind in ("approval", "veto") else "tap",
        "expiresAt": p.get("expiresAt") or "", "outcome": "" if is_open else _outcome(p), "source": p.get("source") or "",
        "priority": alert.get("priority") or "", "page": p.get("page") or ""}
    if kind == "veto" and is_open:
        v["secondsLeft"] = max(0, int((E.ms(p["expiresAt"]) - E.ms(at)) / 1000))
    if isinstance(p.get("approval"), dict):
        v["approval"] = p["approval"]
    return v


def _notes(at: str) -> list[dict[str, Any]]:
    """Every notification still on the list (not dismissed), newest first."""
    return [note_view(p, at) for p in PO.popups("", NOTES_READ, at) if not p.get("dismissedAt")]


def _counts(rows: list[dict[str, Any]]) -> dict[str, int]:
    return {"count": len(rows), "unseen": sum(1 for n in rows if not n["seen"]), "waiting": sum(1 for n in rows if n["waiting"])}


def notes_row(at: str = "") -> dict[str, Any]:
    """The Notifications row itself: where it sits (the top, above every item) and its badge (`unseen`)."""
    return {**NOTES_ROW, **_counts(_notes(at or svc.now()))}


def notifications(limit: int = NOTES_LIMIT, at: str = "") -> dict[str, Any]:
    """The list behind the row: newest first, each with its Eastern time, its one line, its full text and its buttons."""
    at = at or svc.now()
    rows = _notes(at)
    return {"ok": True, "$axf": NOTES_TAG, "at": at, **NOTES_ROW, **_counts(rows), "timeZone": NOTES_ZONE,
            "items": rows[: max(1, min(int(limit or NOTES_LIMIT), NOTES_READ))]}


def notes_seen(ids: Any, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Mark notifications seen (the ids given, or every one on the list): the badge count goes down."""
    at = at or svc.now()
    if ids is not None and (not isinstance(ids, list) or not all(isinstance(i, str) for i in ids)):
        svc.fail("validation", "ids is a list of notification ids (leave it out for all of them)", {"fields": ["ids"]})
    on_list = [n["id"] for n in _notes(at) if not n["seen"]]
    done = S.mark_popups([i for i in on_list if ids is None or i in ids], "seenAt", at)
    if done:
        S.log({"at": at, "op": "overlay-menu.notifications.seen", "ids": done, "from": by})
    return {**notifications(at=at), "marked": len(done)}


def notes_dismiss(nid: str, by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Take one notification off the list. One that still waits for Brett's answer stays: answer it first."""
    at = at or svc.now()
    p = PO.get(nid, at)
    if p["state"] == "open" and p["kind"] in WAITS:
        svc.fail("denied", "This one is still waiting for an answer: answer it first, then it can be dismissed.")
    S.mark_popups([nid], "seenAt", at)
    if S.mark_popups([nid], "dismissedAt", at):
        S.log({"at": at, "op": "overlay-menu.notifications.dismiss", "id": nid, "from": by})
    return {**notifications(at=at), "dismissed": nid}


def notes_clear(by: dict[str, Any], at: str = "") -> dict[str, Any]:
    """Clear all: every notification leaves the list except the ones still waiting for Brett's answer."""
    at = at or svc.now()
    ids = [n["id"] for n in _notes(at) if not n["waiting"]]
    S.mark_popups(ids, "seenAt", at)
    done = S.mark_popups(ids, "dismissedAt", at)
    if done:
        S.log({"at": at, "op": "overlay-menu.notifications.clear", "ids": done, "from": by})
    out = notifications(at=at)
    return {**out, "cleared": len(done), "kept": out["waiting"]}


def notes_act(d: dict, nid: str, body: Any, at: str = "") -> dict[str, Any]:
    """Brett's tap on a notification's button in the phone's own menu (device token). Only a tap is taken
    (`by: {kind: person, tap: <uuid>}`, as on the approval prompt), and only for a notification whose tap is the
    answer; an approval or veto is decided on the phone's approval prompt or through the hub."""
    at = at or svc.now()
    b = body if _obj(body) else {}
    by = b.get("by") if _obj(b.get("by")) else {}
    if by.get("kind") != "person" or not E.is_uuid(by.get("tap")):
        svc.fail("denied", "a notification is answered only by Brett's own tap on the phone")
    p = PO.get(nid, at)
    if p["kind"] not in PO.ANSWERED_HERE:
        svc.fail("denied", "an approval or veto is decided on the phone's approval prompt, in its pop-up or on axHub")
    rec = PO.answer(nid, b.get("button"), {"kind": "person", "who": str(d.get("name") or d["deviceId"]), "via": "phone"}, at)
    S.mark_popups([nid], "seenAt", at)
    target = next((x.get("target", "") for x in rec["buttons"] if x["id"] == rec["answer"]["button"]), "")
    return {"ok": True, "notification": note_view(PO.view(PO.get(nid, at)), at), "target": target, **_counts(_notes(at))}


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
        return {**settings_view(), "pushed": push(who)}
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


@router.get("/overlay-menu/notifications")
def get_overlay_menu_notifications(limit: int = NOTES_LIMIT) -> Any:
    """The Notifications row at the top of the phone overlay menu: every notification, newest first, with the count not seen yet, each one's Eastern time, text and buttons."""
    return _answer(notifications, limit)


@router.post("/overlay-menu/notifications/seen")
async def post_overlay_menu_notifications_seen(request: Request) -> Any:
    """Mark overlay menu notifications seen, the ids given or all of them, so the badge count goes down."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    who = _actor(request)
    return _answer(lambda: notes_seen(b.get("ids"), who))


@router.post("/overlay-menu/notifications/clear")
def post_overlay_menu_notifications_clear(request: Request) -> Any:
    """Clear all overlay menu notifications; the ones still waiting for Brett's answer stay."""
    who = _actor(request)
    return _answer(lambda: notes_clear(who))


@router.post("/overlay-menu/notifications/{nid}/dismiss")
def post_overlay_menu_notification_dismiss(nid: str, request: Request) -> Any:
    """Dismiss one overlay menu notification: it leaves the list. One still waiting for an answer is refused."""
    who = _actor(request)
    return _answer(lambda: notes_dismiss(nid, who))


@router.get("/overlay-menu/look")
def get_overlay_menu_look() -> Any:
    """The phone overlay's own settings: its look (shape, size, icon, opacity, rounding, background, blur, border, shadow, light or dark, skin), colors, position, animations and behavior, with the presets."""
    return _answer(look_view)


@router.put("/overlay-menu/look")
async def put_overlay_menu_look(request: Request) -> Any:
    """Change overlay settings, any of look.*, colors.*, position.*, animations.*, behavior.* (for example {"look.shape": "pill", "colors.background": "accent"}); the rest stay and the phone's overlay follows."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    patch = b["settings"] if isinstance(b.get("settings"), dict) else b
    who = _actor(request)
    return _answer(lambda: save_look(patch, who))


@router.post("/overlay-menu/look/reset")
async def post_overlay_menu_look_reset(request: Request) -> Any:
    """Reset the overlay settings to default: all of them, or one group (look, colors, position, animations, behavior)."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    who = _actor(request)
    return _answer(lambda: reset_look(b.get("group"), who))


@router.get("/overlay-menu/look/presets")
def get_overlay_menu_look_presets() -> Any:
    """The overlay presets: the built-in looks and colour sets, and the ones saved by name."""
    return _answer(lambda: {"ok": True, "$axf": "overlay-look-presets@1", "presets": presets(), "preset": look_view()["preset"]})


@router.post("/overlay-menu/look/presets")
async def post_overlay_menu_look_presets(request: Request) -> Any:
    """Save the overlay's look as it is now as a preset under a name; the same name again replaces it."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    who = _actor(request)
    return _answer(lambda: save_preset(b.get("name"), who))


@router.post("/overlay-menu/look/presets/{pid}/apply")
def post_overlay_menu_look_preset_apply(pid: str, request: Request) -> Any:
    """Load an overlay preset: a whole look replaces every overlay setting, a colour set only the colors."""
    who = _actor(request)
    return _answer(lambda: apply_preset(pid, who))


@router.post("/overlay-menu/look/presets/{pid}/delete")
def post_overlay_menu_look_preset_delete(pid: str, request: Request) -> Any:
    """Delete a saved overlay preset; the overlay keeps its look, and a built-in preset stays."""
    who = _actor(request)
    return _answer(lambda: delete_preset(pid, who))


@router.put("/overlay-menu/bubble")
async def put_overlay_menu_bubble(request: Request) -> Any:
    """Show or hide the Phone Connect bubble on the phone ({"shown": true} or {"shown": false}); a hidden bubble comes back without force-stopping the app."""
    b = await _body(request)
    b = b if isinstance(b, dict) else {}
    who = _actor(request)
    return _answer(lambda: set_bubble(b.get("shown"), who))


# The phone's own addresses (no console token). Registered without decorators on purpose: they are not console
# commands, and the same report is already declared above for the command registry.

async def device_post_state(request: Request) -> Any:
    b = await _body(request)
    return _answer(lambda: take_state(_device(request), b))


def device_get_settings(request: Request) -> Any:
    def run() -> dict[str, Any]:
        _device(request)
        return {"ok": True, "$axf": SETTINGS_TAG, "settings": settings(), "flat": phone_flat(), "overlay": look_nested(look())}
    return _answer(run)


def _phone_by(d: dict) -> dict[str, Any]:
    return {"kind": "device", "who": str(d.get("name") or d["deviceId"])[:160], "via": "phone"}


def device_get_notifications(request: Request, limit: int = NOTES_LIMIT) -> Any:
    def run() -> dict[str, Any]:
        _device(request)
        return notifications(limit)
    return _answer(run)


async def device_post_notifications_seen(request: Request) -> Any:
    b = await _body(request)
    return _answer(lambda: notes_seen(b.get("ids") if _obj(b) else None, _phone_by(_device(request))))


def device_post_notifications_clear(request: Request) -> Any:
    return _answer(lambda: notes_clear(_phone_by(_device(request))))


def device_post_notification_dismiss(nid: str, request: Request) -> Any:
    return _answer(lambda: notes_dismiss(nid, _phone_by(_device(request))))


async def device_post_notification_act(nid: str, request: Request) -> Any:
    b = await _body(request)
    return _answer(lambda: notes_act(_device(request), nid, b))


device_router.add_api_route("/overlay-menu/notifications", device_get_notifications, methods=["GET"])
device_router.add_api_route("/overlay-menu/notifications/seen", device_post_notifications_seen, methods=["POST"])
device_router.add_api_route("/overlay-menu/notifications/clear", device_post_notifications_clear, methods=["POST"])
device_router.add_api_route("/overlay-menu/notifications/{nid}/dismiss", device_post_notification_dismiss, methods=["POST"])
device_router.add_api_route("/overlay-menu/notifications/{nid}/act", device_post_notification_act, methods=["POST"])
device_router.add_api_route("/overlay-menu/state", device_post_state, methods=["POST"])
device_router.add_api_route("/overlay-menu/settings", device_get_settings, methods=["GET"])
