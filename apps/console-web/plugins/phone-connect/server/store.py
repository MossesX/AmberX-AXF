"""Phone Connect records through data-store@1 (namespace `phone`; the plugin folder maps there, data-store-paths.json).

    devices/<deviceId>.json   phone-device@1
    pairings/<code>.json      phone-pairing@1
    commands/<id>.json        phone-command@1 + {"results": [phone-result@1 …], "status": queued|sent|acked|done|failed}
    settings.json             per-feature switches, the tab's layout and how a phone signs in (Settings → Plugins → Phone Connect)
    link.json                 the last device token the console refused (when, how often, why): "disconnected, re-pair"
    approvals.json            which waiting axHub approvals were already pushed to the phone (one prompt per approval)
    popups/<id>.json          popup@1: every pop-up raised on the phone, its buttons, delivery and answer (popups.py)
    log.jsonl                 one line per issue, claim, revoke, command, ack, result, error (never a token)

A phone that signs in through axHub (axhub_auth.py) has no key in its device record: `token` is null and `auth` says
how it signs in ({kind: "axhub", user, since}). No sign-in, session or password is ever written here.
"""
from __future__ import annotations

import time
import threading
from typing import Any

import data_store

FOLDER = "phone-connect"
LOCK = threading.RLock()

# Per-feature switches; every one on by default. Open: a later feature adds its key here (the UI lists them all).
FEATURES: dict[str, dict[str, Any]] = {
    "open_url": {"label": "Open pages", "description": "The console and agents may open a page on the phone (inside its url policy). It opens by itself; a notification to tap is only the fallback."},
    "notify": {"label": "Notifications", "description": "FYIs, fix updates and alerts that pass the Notifications panel reach the phone."},
    "approval": {"label": "Approval prompts", "description": "Approvals and veto countdowns float over whatever is on the phone's screen with Approve and Deny on them (and as a notification); only your tap there decides."},
    "recorder": {"label": "Audio recorder", "description": "Start, stop and read the phone's audio-output recorder (a start always asks you first)."},
    "voice": {"label": "Voice line", "description": "The console assistant may say a line or listen once through the phone."},
    "popup": {"label": "Pop-ups", "description": "Features may ask you something on the phone with their own text and buttons (a step over its time cap, a loop that stopped); your tap is the answer, no answer = the pop-up's default."},
    "follow": {"label": "Follow Amber on the phone", "description": "When Follow Amber is on and Amber shows a screen, the console also comes to the front on the phone at that screen."},
}
FEATURE_OF = {"open_url": "open_url", "notify": "notify", "approval": "approval", "recorder.start": "recorder",
              "recorder.stop": "recorder", "recorder.status": "recorder", "voice": "voice"}


def _pd() -> data_store.PluginData:
    return data_store.plugin(FOLDER)


_listed: dict[str, tuple[int, list[str]]] = {}  # folder → (its mtime, the ids in it), while the files are the store


def _list(kind: str) -> list[str]:
    """The ids in one of the plugin's folders. While the files are the store (local / shadow) the listing is kept until
    the folder changes (its mtime moves when a file is added or removed); on axf-data it is asked for every time."""
    d = _pd().path(kind)
    stamp = None
    try:
        key = data_store.key_for(d)
        if not key or data_store.mode_of(key) in ("local", "shadow"):
            stamp = d.stat().st_mtime_ns
            hit = _listed.get(str(d))
            # a folder touched in the last 2 s is listed again: two changes inside one mtime tick must both show
            if hit and hit[0] == stamp and time.time_ns() - stamp > 2_000_000_000:
                return list(hit[1])
    except OSError:
        stamp = None
    out = [f[: -len(".json")] for f in data_store.list_files(d) if f.endswith(".json") and "/" not in f]
    if stamp is not None:
        _listed[str(d)] = (stamp, out)
    return list(out)


# ---- devices

def device(device_id: str) -> dict | None:
    if not device_id or "/" in device_id or ".." in device_id:
        return None
    d = _pd().read_json(f"devices/{device_id}.json", None)
    return d if isinstance(d, dict) else None


def devices() -> list[dict]:
    out = [d for d in (device(i) for i in _list("devices")) if d]
    return sorted(out, key=lambda d: d.get("pairedAt") or d.get("updatedAt") or "", reverse=True)


def save_device(d: dict) -> dict:
    with LOCK:
        _pd().write_json(f"devices/{d['deviceId']}.json", d)
    return d


def forget_device(device_id: str) -> bool:
    with LOCK:
        return data_store.remove(_pd().path(f"devices/{device_id}.json"))


def paired() -> list[dict]:
    return [d for d in devices() if d.get("state") == "paired"]


def archive_device(d: dict, why: str, by: dict, at: str) -> dict:
    """Retire a pairing without deleting it: the record stays in place (name, history, capability state) with its key
    switched off and an `archived` note, so it shows as retired and is never a target again. The dead key's hash stays
    so that phone is told to pair again (`revoked`), not treated as a stranger."""
    tok = d.get("token") if isinstance(d.get("token"), dict) else {}
    return save_device({**d, "state": "revoked", "token": None, "revokedAt": at, "updatedAt": at,
                        "revokedHash": tok.get("hash") or d.get("revokedHash", ""), "archived": {"at": at, "why": why, "by": by}})


def archived() -> list[dict]:
    return [d for d in devices() if isinstance(d.get("archived"), dict)]


# ---- pairings

def pairing(code: str) -> dict | None:
    if not code or not code.isalnum():
        return None
    p = _pd().read_json(f"pairings/{code}.json", None)
    return p if isinstance(p, dict) else None


def pairings() -> list[dict]:
    return [p for p in (pairing(c) for c in _list("pairings")) if p]


def pending_pairing() -> dict | None:
    for p in sorted(pairings(), key=lambda p: p.get("issuedAt") or "", reverse=True):
        if p.get("state") == "pending":
            return p
    return None


def save_pairing(p: dict) -> dict:
    with LOCK:
        _pd().write_json(f"pairings/{p['code']}.json", p)
    return p


# ---- commands

def command(cid: str) -> dict | None:
    if not cid or not all(ch.isalnum() or ch == "-" for ch in cid):
        return None
    c = _pd().read_json(f"commands/{cid}.json", None)
    return c if isinstance(c, dict) else None


# A finished command (done / failed) never changes again, so its file is read once per process and then served from
# memory: the phone's long poll lists the commands every second, and reading every finished file each time kept a
# core busy. Open commands are always read fresh; the folder listing still decides what exists.
FINAL = ("done", "failed")
_final: dict[str, dict[str, dict]] = {}  # data folder → id → finished command


def _finals() -> dict[str, dict]:
    return _final.setdefault(str(_pd().dir), {})


def commands(device_id: str = "", limit: int = 100, open_only: bool = False) -> list[dict]:
    """The commands, newest first. `open_only`: only those not finished (what the phone's poll looks through)."""
    import copy
    kept = _finals()
    ids = _list("commands")
    out = []
    for i in ids:
        c = kept.get(i)
        if c is not None and open_only:
            continue
        if c is None:
            c = command(i)
            if c and c.get("status") in FINAL:
                kept[i] = c
        if c and (not device_id or c.get("deviceId") == device_id) and not (open_only and c.get("status") in FINAL):
            out.append(c)
    if len(kept) > len(ids):
        have = set(ids)
        for i in [k for k in kept if k not in have]:
            kept.pop(i, None)
    return [copy.deepcopy(c) for c in sorted(out, key=lambda c: c.get("at") or "", reverse=True)[:limit]]


def save_command(c: dict) -> dict:
    with LOCK:
        _finals().pop(c["id"], None)
        _pd().write_json(f"commands/{c['id']}.json", c)
    return c


def drop_command(cid: str) -> bool:
    with LOCK:
        _finals().pop(cid, None)
        return data_store.remove(_pd().path(f"commands/{cid}.json"))


# ---- settings + log

LAYOUTS = ("tabs", "stacked", "split")  # the settings tab's layout (UI Review choice phone-connect-settings)
# How a phone signs in (axhub_auth.py): either = a device key or the axHub sign-in; axhub = the axHub sign-in only
# (a device key is then refused and no new one is ever made).
SIGN_INS = ("either", "axhub")


def settings() -> dict[str, Any]:
    s = _pd().read_json("settings.json", {})
    s = s if isinstance(s, dict) else {}
    feats = s.get("features") if isinstance(s.get("features"), dict) else {}
    layout = s.get("layout") if s.get("layout") in LAYOUTS else LAYOUTS[0]
    sign_in = s.get("signIn") if s.get("signIn") in SIGN_INS else SIGN_INS[0]
    return {"features": {k: feats.get(k) is not False for k in FEATURES}, "layout": layout, "signIn": sign_in}


def save_settings(patch: dict[str, Any]) -> dict[str, Any]:
    """Per-key switches. A `consolePresence` key is the console's heartbeat, not a setting (see note_console): it is
    taken out first, kept in memory only, and a patch holding nothing else writes nothing."""
    if isinstance(patch, dict) and "consolePresence" in patch:
        note_console(patch.get("consolePresence"))
        patch = {k: v for k, v in patch.items() if k != "consolePresence"}
        if not patch:
            return settings()
    with LOCK:
        cur = settings()
        feats = patch.get("features") if isinstance(patch.get("features"), dict) else {}
        for k, v in feats.items():
            if k in FEATURES and isinstance(v, bool):
                cur["features"][k] = v
        if patch.get("layout") in LAYOUTS:
            cur["layout"] = patch["layout"]
        if patch.get("signIn") in SIGN_INS:
            cur["signIn"] = patch["signIn"]
        _pd().write_json("settings.json", cur)
    return cur


def feature_on(command_name: str) -> bool:
    return settings()["features"].get(FEATURE_OF.get(command_name, ""), True)


def sign_in() -> str:
    """How a phone signs in: `either` or `axhub` (axHub sign-in only)."""
    return settings()["signIn"]


def feature(key: str) -> bool:
    """A feature switch by its own key (the ones that are not one command: `follow`)."""
    return settings()["features"].get(key, True)


# ---- console presence: is Brett looking at the console right now? (Brett, Dec 20 2026)
# Every open console window (web/index.tsx) reports itself while it is visible and focused, and again when it stops
# being so. While one is active, pop-ups don't pop (no phone overlay): the alert goes to the bell only. Kept in memory
# on purpose: it is live state, not data, and a console server that restarted knows of no window = pop-ups pop.

CONSOLE_TTL_S = 45  # a window not heard from this long is not active (it reports every 15 s while it is)
_console: dict[str, tuple[bool, float]] = {}  # window id → (active, when it said so, monotonic)


def note_console(v: Any, now_s: float | None = None) -> bool:
    """One window's heartbeat: {client: <window id>, active: bool}. Returns whether the console counts as active now."""
    if isinstance(v, dict):
        cid = str(v.get("client") or "")[:64]
        if cid:
            with LOCK:
                _console[cid] = (v.get("active") is True, time.monotonic() if now_s is None else now_s)
                if len(_console) > 64:  # windows that went away without a last word
                    for k, _ in sorted(_console.items(), key=lambda kv: kv[1][1])[: len(_console) - 64]:
                        _console.pop(k, None)
    return console_active(now_s)


def console_active(now_s: float | None = None) -> bool:
    """True while any console window said it is visible and focused within CONSOLE_TTL_S."""
    t = time.monotonic() if now_s is None else now_s
    with LOCK:
        return any(on and t - at <= CONSOLE_TTL_S for on, at in _console.values())


def forget_console() -> None:
    with LOCK:
        _console.clear()


# ---- link (the last refused device token) + approvals already pushed

def link() -> dict[str, Any]:
    v = _pd().read_json("link.json", {})
    return v if isinstance(v, dict) else {}


def save_link(v: dict[str, Any]) -> dict[str, Any]:
    with LOCK:
        _pd().write_json("link.json", v)
    return v


def approvals() -> dict[str, Any]:
    v = _pd().read_json("approvals.json", {})
    v = v if isinstance(v, dict) else {}
    return {**v, "pushed": v.get("pushed") if isinstance(v.get("pushed"), dict) else {}}


def save_approvals(v: dict[str, Any]) -> dict[str, Any]:
    with LOCK:
        _pd().write_json("approvals.json", v)
    return v


# ---- pop-ups (popup@1, popups.py)

def popup(pid: str) -> dict | None:
    if not pid or not all(ch.isalnum() or ch == "-" for ch in pid):
        return None
    p = _pd().read_json(f"popups/{pid}.json", None)
    return p if isinstance(p, dict) else None


def popups(limit: int = 50) -> list[dict]:
    """The pop-ups, newest first."""
    out = [p for p in (popup(i) for i in _list("popups")) if p]
    return sorted(out, key=lambda p: p.get("at") or "", reverse=True)[:limit]


def save_popup(p: dict) -> dict:
    with LOCK:
        _pd().write_json(f"popups/{p['id']}.json", p)
    return p


def mark_popups(ids: list[str], field: str, at: str) -> list[str]:
    """Stamp `field` (seenAt / dismissedAt: the overlay menu's Notifications list) on the pop-ups that lack it, each
    read again under the lock so an answer saved meanwhile is kept. The ids it stamped."""
    done: list[str] = []
    with LOCK:
        for pid in ids:
            p = popup(pid)
            if p and not p.get(field):
                save_popup({**p, field: at})
                done.append(pid)
    return done


def log(entry: dict[str, Any]) -> None:
    """One journal line; never a token. A log that can't be written never stops a call."""
    try:
        _pd().append_jsonl("log.jsonl", {k: v for k, v in entry.items() if k != "token"})
    except Exception:  # noqa: BLE001
        pass


def read_log(limit: int = 100) -> list[dict]:
    import json
    lines = (_pd().read_text("log.jsonl", "") or "").splitlines()[-limit:]
    out = []
    for ln in lines:
        try:
            out.append(json.loads(ln))
        except ValueError:
            pass
    return out
