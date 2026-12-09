"""The one answer of a session start (session-start@1, framework/spec/SESSION-START.md).

`claude_session_start` answers one bundle, so a session needs no second call before it works:

    agent      the crew agent it works as                     (the plugin's own store; the caller fills it in)
    settings   the Claude settings in force                   (capability axf.claude-settings@1)
    builds     the builds this session already started        (the builds store, read by builds.mjs)
    rules      the rules to load, each file with its hash     (the checkout; the go pass is not touched)
    recording  session recording, started or why not          (recording.py)
    banner     its in-progress banner entry                   (capability service `activity()`, see ClaudeSessions)
    checkIn    the check-in token and where the marker is     (checkin_* below)

Every part answers by itself: one that can't be read says so (`available: false`, `reason`) and never fails the start.
Nothing here calls a model.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import subprocess
import time
from pathlib import Path
from typing import Any

import plugin_services

from . import recording

TAG = "session-start@1"
CHECKIN_TAG = "session-checkin@1"
CHECKIN_ENV = "AXF_SESSION_CHECKIN"
SETTINGS = "axf.claude-settings@1"
BUILDS_CLI = Path(__file__).resolve().parent / "builds.mjs"
BUILDS_TIMEOUT_S = 10
BUILD_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")
# What every session loads before anything else (rule load-rules-go-pass); a headless build gets its rules in its brief.
RULE_FILES = (
    ("CLAUDE.md", "project rules"),
    ("_claude/shared/rules/RULES.md", "shared rules"),
    ("_claude/rules/RULES.md", "project rules"),
    ("_claude/THREADS.md", "threads log"),
)
BANNER_SID = re.compile(r"^[A-Za-z0-9-]{1,40}$")  # an id the banner already uses for a Claude Code session's own row
ENDED_LINGER_S = 3600
MARKER_KEEP_S = 7 * 86400


# ---------------------------------------------------------------- check-in

def new_token() -> str:
    return secrets.token_urlsafe(24)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def marker_file(data_dir: Path, sid: str) -> Path:
    return data_dir / "checkins" / f"{sid}.json"


def write_marker(data_dir: Path, s: dict[str, Any]) -> str:
    """The check-in marker of one session: who checked in and when, with the token's hash (never the token).
    A hook on the console's machine reads it to know the session started properly. '' when it can't be written."""
    f = marker_file(data_dir, s["id"])
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_suffix(f".tmp-{os.getpid()}")
        # axf-data: not data (the check-in marker of session-start@1: a local copy of the session record's check-in, for a guard that reads it without a network call)
        tmp.write_text(json.dumps({"$axf": CHECKIN_TAG, "session": s["id"], "client": s["client"], "agent": s.get("agent", ""),
                                   "at": (s.get("checkedIn") or {}).get("at", ""), "tokenSha256": token_hash(s.get("checkIn", ""))}, indent=1) + "\n")
        os.chmod(tmp, 0o600)
        tmp.replace(f)
        for old in f.parent.glob("*.json"):  # markers of sessions that never said they ended
            if time.time() - old.stat().st_mtime > MARKER_KEEP_S:
                old.unlink()
    except OSError:
        return ""
    return str(f)


def drop_marker(data_dir: Path, sid: str) -> None:
    try:
        marker_file(data_dir, sid).unlink()
    except OSError:
        pass


def checkin_of(s: dict[str, Any], marker: str) -> dict[str, Any]:
    """What the session itself gets back: the token, the env to carry it in and where the marker is."""
    c = s.get("checkedIn") or {}
    return {"$axf": CHECKIN_TAG, "token": s.get("checkIn", ""), "at": c.get("at", ""), "count": c.get("count", 0),
            "env": {CHECKIN_ENV: s.get("checkIn", "")}, "marker": marker}


def token_ok(s: dict[str, Any], token: str) -> bool:
    return bool(token and s.get("checkIn") and secrets.compare_digest(token, s["checkIn"]))


# ---------------------------------------------------------------- settings

def settings() -> dict[str, Any]:
    """The Claude settings in force, as {key: value} (capability axf.claude-settings@1)."""
    svc = plugin_services.get(SETTINGS)
    if svc is None:
        return {"available": False, "reason": "the Claude settings plugin is off or not installed", "values": {}}
    try:
        v = svc.get()
    except Exception as e:  # noqa: BLE001 — a start never fails on another plugin
        return {"available": False, "reason": f"the Claude settings could not be read: {str(e)[:160]}", "values": {}}
    if not isinstance(v, dict) or v.get("ok") is False:
        return {"available": False, "reason": str((v or {}).get("message") or "the Claude settings could not be read")[:200] if isinstance(v, dict) else "the Claude settings could not be read", "values": {}}
    values = {str(s["key"]): s.get("value") for s in v.get("settings") or [] if isinstance(s, dict) and isinstance(s.get("key"), str)}
    out: dict[str, Any] = {"available": True, "values": values}
    for k in ("rev", "updatedAt"):
        if isinstance(v.get(k), (str, int)):
            out[k] = v[k]
    return out


# ---------------------------------------------------------------- builds

def builds(root: Path, session: str, named: list[str]) -> dict[str, Any]:
    """The builds this session already started (builds.mjs: one read of the builds store, never a write)."""
    named = [b for b in named if BUILD_ID.match(b)][:5]
    if not session and not named:
        return {"available": True, "items": []}
    cmd = ["node", str(BUILDS_CLI), "--session", session]
    for b in named:
        cmd += ["--build", b]
    try:
        p = subprocess.run(cmd, cwd=root, capture_output=True, text=True, timeout=BUILDS_TIMEOUT_S)
        lines = p.stdout.strip().splitlines()
        r = json.loads(lines[-1]) if lines else {}
    except (OSError, subprocess.TimeoutExpired, ValueError) as e:
        return {"available": False, "reason": f"the builds store could not be read ({type(e).__name__})", "items": []}
    if not isinstance(r, dict) or not r.get("ok"):
        return {"available": False, "reason": str((r or {}).get("message") or "the builds store could not be read")[:200] if isinstance(r, dict) else "the builds store could not be read", "items": []}
    return {"available": True, "items": [x for x in r.get("items") or [] if isinstance(x, dict)][:20]}


# ---------------------------------------------------------------- rules

def rules(root: Path, client: str) -> dict[str, Any]:
    """The rules to load: each file with its size and hash, so a session can tell what it has is current.
    The go pass is not part of this: a session that can't reach the console still follows rule load-rules-go-pass."""
    go_pass = {"changed": False, "note": "The go pass works as before: a session that can't load the rules stops and asks Brett for a go."}
    if client == "headless":
        return {"source": "brief", "load": "A headless build's rules are in its brief; load nothing else.", "files": [], "goPass": go_pass}
    files = []
    for rel, what in RULE_FILES:
        f = root / rel
        try:
            raw = f.read_bytes()
            files.append({"path": rel, "what": what, "exists": True, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
        except OSError:
            files.append({"path": rel, "what": what, "exists": False, "bytes": 0, "sha256": ""})
    return {"source": "files", "load": "Read every file listed, whole, before anything else.", "files": files, "goPass": go_pass}


# ---------------------------------------------------------------- recording

def recording_now(s: dict[str, Any], hub_connected: bool) -> dict[str, Any]:
    """Session recording at the start: what the recorder answered already, `starting` while it is being asked (off the
    request), or `off` with the reason."""
    if s.get("recording"):
        return s["recording"]
    if s["client"] not in recording.CLIENTS:
        return {"state": "off", "message": "headless builds are never recorded"}
    if not recording.setting_on("recording.autoStart"):
        return {"state": "off", "message": "Record every session is switched off"}
    if not hub_connected:
        return {"state": "off", "message": "axHub isn't connected, so the recorder can't be asked"}
    return {"state": "starting", "name": recording.name_of(s), "group": str(s["id"])[:80], "message": "the recorder is being asked; claude_session_agent shows its answer"}


# ---------------------------------------------------------------- the in-progress banner entry

def banner_id(sid: str) -> str:
    """The session's banner entry id. A short id is the one a Claude Code session's own hooks report under, so both
    land on one row."""
    return f"claude:{sid}" if BANNER_SID.match(sid) else f"claude-session:{sid}"


def banner_item(s: dict[str, Any], agent_name: str, age_s: float, active_s: float) -> dict[str, Any] | None:
    """One session as an in-progress entry (the open `activity()` shape every banner feed reads), or None once an
    ended session has lingered long enough."""
    ended = s.get("status") == "ended"
    if ended and age_s > ENDED_LINGER_S:
        return None
    what = s.get("summary") or f"{s['client']} session"
    item: dict[str, Any] = {"id": banner_id(s["id"]), "kind": "session", "title": f"{agent_name}: {what}"[:160] if agent_name else str(what)[:160],
                            "detail": f"Claude {s['client']} session{' (waiting for the agent pick)' if s.get('status') == 'asking' else ''}",
                            "state": "done" if ended else "stale" if age_s > active_s else "running",
                            "startedAt": s.get("startedAt"), "updatedAt": s.get("lastSeen") or s.get("startedAt"), "by": agent_name}
    if ended:
        item["finishedAt"] = s.get("endedAt") or s.get("lastSeen") or s.get("startedAt")
    return item


def banner_of(s: dict[str, Any], agent_name: str, shown: bool) -> dict[str, Any]:
    it = banner_item(s, agent_name, 0, 1) or {}
    return {"id": banner_id(s["id"]), "state": it.get("state", "done"), "title": it.get("title", ""), "shown": shown,
            **({} if shown else {"reason": "no banner feed is installed: the entry shows once one is"})}
