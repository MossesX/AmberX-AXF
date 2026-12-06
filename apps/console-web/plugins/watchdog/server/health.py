"""Watchdog — systems check items (axf.health@1) for the rule "nothing dead may hold the line".

Dec 4-5 2026: a failed build held the active place and a step said `building` with no session for about a day, and the
build recovery watchdog's last host pass was dated Nov 30. Its heartbeat (the cron reaching it every minute) stayed
fresh the whole time, so the existing items stayed green: the cron ran, every watch was off, no pass happened.

  watchdog.host-pass-fresh  red when the build recovery watchdog's last host PASS (a watch really ran; never the
                            heartbeat) is older than two periods. Says what broke and since when. Auto fix rewrites
                            its schedule, turns its pass back on and restarts the timer on the VPS (one veto call).
  watchdog.dead-line        amber while a dead holder (a failed build holding the active place) or a ghost step (marked
                            building, no live session) is past the rule's grace and still waits to be cleared; red
                            when one has been dead for over 15 minutes. Nothing to fix by hand: the watchdog pass
                            clears them, so a red here means the pass is not doing it.

Everything is read through the console's data layer (server/data_store.py): the watchdog's state documents in the
pipeline folder (last pass), the builds store, and this plugin's data folder (settings.json, the cleared log). The
console container cannot see the host's tmux sessions or processes: there a building step is judged dead only when
its record carries a session end (the host wrote it); on the host the live sessions are listed as well.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import data_store as ds
import plugin_services

CAPABILITY = "axf.health@1"
OWNER = Path(__file__).resolve().parents[1].name  # this plugin's folder
HOST_PASS_ID = "watchdog.host-pass-fresh"
DEAD_LINE_ID = "watchdog.dead-line"

PERIOD_MIN = 5            # the host pass's period: its cron fires every minute, every watch is due within this
STALE_PERIODS = 2         # red when the last pass is older than this many periods
RED_AFTER_MIN = 15        # a dead holder or ghost step still there after this long is red
DEFAULT_GRACE_MIN = 5     # the rule's own grace (watchdog.deadLine.deadHolderMinutes / ghostStepMinutes)
CLEARED_LOG = "cleared.jsonl"   # this plugin's data folder: one row per clear ({at, kind, buildId, stepId, action, reason})
SETTINGS = "settings.json"
STATE_FILES = ("watchdogs.json", "build-watchdog.json")  # the recovery watchdog's state documents (lastPass)

HOST_DIR = os.environ.get("AXF_WATCHDOG_HOST_DIR", "/opt/axf")  # the console's checkout on the VPS host
CRON = "/etc/cron.d/axf-build-watchdog"
# Rewrites the recovery watchdog's cron from its template, reinstalls the watchdog schedules (which also turns the
# recovery pass back on when its switches are off) and restarts the timer. Idempotent.
FIX_COMMAND = (f"cd {HOST_DIR} && grep -v '^#' deploy/cron/axf-build-watchdog | sed 's#__DIR__#{HOST_DIR}#g' > {CRON}"
               f" && chmod 644 {CRON} && node deploy/watchdog/cron.mjs install --dir {HOST_DIR}"
               " && (systemctl restart cron 2>/dev/null || service cron restart)")

FLOW = "pipeline-2"
FAILED = "failed"
# pipeline-2@1: the statuses a build holds the one active place in (first main pull up to the merge into main)
ACTIVE = ("pulling-main", "assigning-models", "ready", "sending", "building", "build-complete", "merging-pr",
          "pr-pulling-main", "running-ci", "merging-main")
CLOSED = ("landed", "complete", "completed", "built", "archived", "rejected", "cancelled", "canceled")
_AUTOFIXER = re.compile(r"pipeline-autofixer|^autofix-|^axf-autofix-", re.I)
_END_MARKS = ("endedAt", "exitAt", "sessionEndedAt")
_SEEN_MARKS = ("lastSeenAt", "beatAt", "heartbeatAt")


# ------------------------------------------------------------------ small helpers

def _ms(v: Any) -> float | None:
    """An ISO time (or epoch ms) as epoch ms; None when it is not a time."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v) if v > 0 else None
    if not isinstance(v, str) or not v.strip():
        return None
    try:
        d = datetime.fromisoformat(v.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp() * 1000


def _when(ms: float | None) -> str:
    """Phone-readable UTC time: 'Nov 30 2026 2:05 PM UTC'."""
    if ms is None:
        return "never"
    d = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return f"{d.strftime('%b')} {d.day} {d.year} {d.hour % 12 or 12}:{d.minute:02d} {'AM' if d.hour < 12 else 'PM'} UTC"


def _ago(minutes: float) -> str:
    m = int(minutes)
    if m < 120:
        return f"{m} min"
    if m < 48 * 60:
        return f"{m // 60} h {m % 60} min"
    return f"{m // 1440} days"


def state_dir() -> Path:
    """The folder the recovery watchdog keeps its state in (the same rule it uses itself)."""
    for k in ("AXF_WATCHDOGS_DIR", "AXF_PIPELINE_DIR"):
        if os.environ.get(k):
            return Path(os.environ[k])
    hub = Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects") / "amberx-axf" / "_data"
    return hub / "pipeline" if hub.exists() else Path.home() / ".axf" / "pipeline"


def settings() -> dict[str, Any]:
    """The rule's settings from this plugin's data folder, with the defaults for what is not set."""
    try:
        raw = ds.plugin(OWNER).read_json(SETTINGS, {})
    except Exception:  # noqa: BLE001 — unreadable settings are the defaults
        raw = {}
    raw = raw if isinstance(raw, dict) else {}

    def minutes(key: str) -> float:
        v = raw.get(key)
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else float(DEFAULT_GRACE_MIN)

    return {"enabled": raw.get("watchdog.deadLine.enabled") is not False,
            "deadHolderMinutes": minutes("watchdog.deadLine.deadHolderMinutes"),
            "ghostStepMinutes": minutes("watchdog.deadLine.ghostStepMinutes")}


def cleared(limit: int = 200) -> list[dict[str, Any]]:
    """The watchdog's cleared log, newest first."""
    try:
        text = ds.plugin(OWNER).read_text(CLEARED_LOG, "")
    except Exception:  # noqa: BLE001 — no log yet
        return []
    rows: list[dict[str, Any]] = []
    for line in reversed(str(text or "").splitlines()[-2000:]):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
            if len(rows) >= limit:
                break
    return rows


# ------------------------------------------------------------------ the host pass

def last_host_pass() -> dict[str, Any]:
    """The newest pass the recovery watchdog recorded: {at (ms | None), heartbeat (ms | None), readable}."""
    at: float | None = None
    beat: float | None = None
    readable = False
    for name in STATE_FILES:
        try:
            doc = ds.read_json(state_dir() / name, None)
        except Exception:  # noqa: BLE001 — one unreadable document does not hide the other
            continue
        if not isinstance(doc, dict):
            continue
        readable = True
        p, t = _ms(doc.get("lastPass")), _ms(doc.get("lastTick"))
        at = p if p is not None and (at is None or p > at) else at
        beat = t if t is not None and (beat is None or t > beat) else beat
    return {"at": at, "heartbeat": beat, "readable": readable}


def host_pass_probe(now_ms: float | None = None) -> dict[str, Any]:
    now = now_ms if now_ms is not None else time.time() * 1000
    p = last_host_pass()
    limit = PERIOD_MIN * STALE_PERIODS
    fix = [f"Auto fix runs on the VPS: {FIX_COMMAND}"]
    if not p["readable"]:
        return {"status": "unknown", "summary": "Couldn't read the build recovery watchdog's state: its last host pass is not known.",
                "details": [f"Looked for {', '.join(STATE_FILES)} in {state_dir()}."]}
    if p["at"] is None:
        return {"status": "error", "summary": "The build recovery watchdog has never run a host pass: dead builds and ghost steps are not cleared.",
                "details": fix}
    age = (now - p["at"]) / 60000
    if age <= limit:
        return {"status": "ok", "summary": f"The build recovery watchdog's last host pass was {max(0, int(age))} min ago ({_when(p['at'])})."}
    beating = p["heartbeat"] is not None and (now - p["heartbeat"]) / 60000 <= limit
    why = ("Its cron still reaches it every minute, but no watch runs: its watches are switched off or fail to load."
           if beating else "Its cron is not reaching it at all: the schedule is gone or the timer is stopped.")
    return {"status": "error",
            "summary": f"The build recovery watchdog has not run a host pass since {_when(p['at'])} ({_ago(age)} ago): "
                       "a failed build can hold the active place and a step with no session stays 'building', and nothing clears them.",
            "details": [why, f"A pass is expected every {PERIOD_MIN} min; this turns red after {limit} min without one.", *fix]}


def host_pass_autofix(vps_run: Callable[[str], Any] | None) -> dict[str, Any]:
    """Restart the recovery watchdog's timer: on the VPS through the registry's runner, directly when this is the host."""
    if callable(vps_run):
        return vps_run(FIX_COMMAND)
    if os.environ.get("AXF_WATCHDOG_HOST") != "request" and Path(HOST_DIR, "deploy/watchdog/cron.mjs").exists():
        try:
            r = subprocess.run(["bash", "-c", FIX_COMMAND], capture_output=True, text=True, timeout=180)
        except (OSError, subprocess.TimeoutExpired) as e:
            return {"state": "failed", "message": f"Couldn't restart the recovery watchdog's timer: {str(e)[:200]}"}
        if r.returncode == 0:
            return {"state": "done", "message": "Recovery watchdog schedule rewritten, pass turned on, timer restarted."}
        return {"state": "failed", "message": f"Restart failed: {(r.stderr or r.stdout or '').strip()[-200:]}"}
    return {"state": "failed", "message": f"Can't reach the VPS from here (no axHub vps.run). Run on the VPS: {FIX_COMMAND}"}


# ------------------------------------------------------------------ the dead line

def _tag(b: dict[str, Any], key: str, field: str = "at") -> bool:
    v = b.get(key)
    return isinstance(v, dict) and bool(str(v.get(field) or ""))


def is_dead_holder(b: dict[str, Any]) -> bool:
    """A failed build that still holds the one active place (pipeline-2@1 holdsPlace, not beside the line)."""
    if b.get("flow") != FLOW or b.get("deleted") or b.get("status") != FAILED or b.get("failedFrom") not in ACTIVE:
        return False
    if _tag(b, "pipeline", "heldAt") or _tag(b, "emergency") or _tag(b, "hand"):
        return False
    aside = b.get("aside")
    stepped = isinstance(aside, dict) and str(aside.get("at") or "") and str(aside.get("at"))[:40] >= str(b.get("statusAt") or "")[:40]
    return not stepped


def open_builds() -> list[dict[str, Any]] | None:
    """Every build that can hold the line or have a step building, through the builds store. None = unreadable."""
    out: list[dict[str, Any]] = []
    offset: int | None = 0
    try:
        while offset is not None:
            page = ds.builds_page(status=[*ACTIVE, FAILED], limit=ds.PAGE_MAX, offset=offset)
            if not page.get("ok"):
                return None
            out += [b for b in page.get("items") or [] if isinstance(b, dict)]
            offset = page.get("next")
    except Exception:  # noqa: BLE001 — an unreadable store is reported, never guessed around
        return None
    return out


def host_sessions() -> list[str] | None:
    """Live tmux session names plus every claude command line, when this process is on the host. None = not visible."""
    if os.environ.get("AXF_WATCHDOG_HOST") == "request" or not shutil.which("tmux"):
        return None
    try:
        t = subprocess.run(["tmux", "list-sessions", "-F", "#{session_name}"], capture_output=True, text=True, timeout=10)
        p = subprocess.run(["ps", "-eo", "args="], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode != 0 or (t.returncode != 0 and "no server running" not in (t.stderr or "")):
        return None
    return [x.strip() for x in t.stdout.splitlines() if x.strip()] + [a for a in p.stdout.splitlines() if "claude" in a]


def _step_live(b: dict[str, Any], s: dict[str, Any], live: list[str]) -> bool:
    base = f"{b.get('id')}--{s.get('id')}"
    names = [n for n in (str(s.get("tmux") or ""), f"axf-{base}") if n]
    return any(line == n or f"{n}--" in line or re.search(rf"(^|\s|=){re.escape(n)}(\s|$)", line) for line in live for n in names)


def find_waiting(builds: list[dict[str, Any]], live: list[str] | None, now_ms: float, st: dict[str, Any]) -> dict[str, Any]:
    """Dead holders and ghost steps past the rule's grace: {waiting: [{kind, buildId, stepId, minutes, since}], unjudged}."""
    waiting: list[dict[str, Any]] = []
    unjudged = 0
    for b in builds:
        bid = str(b.get("id") or "")
        if not bid or b.get("deleted"):
            continue
        if is_dead_holder(b):
            since = _ms(b.get("statusAt")) or _ms(b.get("updatedAt"))
            mins = (now_ms - since) / 60000 if since is not None else None
            if mins is None or mins > st["deadHolderMinutes"]:
                waiting.append({"kind": "dead-holder", "buildId": bid, "stepId": "", "minutes": mins, "since": since,
                                "what": f"{bid} is failed{' at ' + str(b.get('failedFrom')) if b.get('failedFrom') else ''} and still holds the active place"})
        if b.get("status") in CLOSED or _AUTOFIXER.search(bid) or _AUTOFIXER.search(str(b.get("source") or "")):
            continue
        for s in b.get("steps") or []:
            if not isinstance(s, dict) or s.get("status") != "building" or not s.get("id") or _AUTOFIXER.search(str(s.get("tmux") or "")):
                continue
            ended = max((t for t in (_ms(s.get(k)) for k in _END_MARKS) if t is not None), default=None)
            if live is not None:
                if _step_live(b, s, live):
                    continue
                seen = [t for t in (_ms(s.get(k)) for k in (*_SEEN_MARKS, *_END_MARKS, "statusAt")) if t is not None]
                since = max(seen) if seen else None
            elif ended is not None or s.get("exitCode") is not None:
                since = ended or _ms(s.get("statusAt"))  # the host recorded the session's end and the step still says building
            else:
                unjudged += 1  # no session list here and no recorded end: the host's pass judges it
                continue
            mins = (now_ms - since) / 60000 if since is not None else None
            if mins is None or mins > st["ghostStepMinutes"]:
                exit_ = f", exit {s.get('exitCode')}" if s.get("exitCode") is not None else ""
                waiting.append({"kind": "ghost-step", "buildId": bid, "stepId": str(s["id"]), "minutes": mins, "since": since,
                                "what": f"{bid} {s['id']} says building with no live session{exit_}"})
    return {"waiting": waiting, "unjudged": unjudged}


def dead_line_probe(now_ms: float | None = None, live: list[str] | None = None) -> dict[str, Any]:
    now = now_ms if now_ms is not None else time.time() * 1000
    st = settings()
    builds = open_builds()
    if builds is None:
        return {"status": "unknown", "summary": "Couldn't read the builds store: dead holders and ghost steps can't be checked from here."}
    found = find_waiting(builds, live if live is not None else host_sessions(), now, st)
    waiting = found["waiting"]
    log = cleared()
    day = [r for r in log if (_ms(r.get("at")) or 0) >= now - 24 * 3600 * 1000]
    last = f" Last clear: {log[0].get('buildId', '?')}{' ' + str(log[0]['stepId']) if log[0].get('stepId') else ''} ({log[0].get('action') or log[0].get('kind') or 'cleared'}) {_when(_ms(log[0].get('at')))}." if log else ""
    tail = ([f"{found['unjudged']} building step(s) can only be judged on the host: the console can't see its sessions."] if found["unjudged"] else [])
    off = [] if st["enabled"] else ["The rule is switched off (Settings → Plugins → Watchdog → watchdog.deadLine.enabled): the watchdog will not clear these."]
    if not waiting:
        if not st["enabled"]:
            return {"status": "warn", "summary": "The rule 'nothing dead may hold the line' is switched off: a failed build or a ghost step would hold the line until someone notices.",
                    "details": off + tail}
        return {"status": "ok", "summary": f"Nothing dead holds the line: {len(day)} cleared in the last 24 h.{last}", "details": tail}

    def line(w: dict[str, Any]) -> str:
        return f"{w['what']}, {'for ' + _ago(w['minutes']) + ' (since ' + _when(w['since']) + ')' if w['minutes'] is not None else 'no time recorded'}."

    worst = max((w["minutes"] if w["minutes"] is not None else float("inf")) for w in waiting)
    holders = sum(1 for w in waiting if w["kind"] == "dead-holder")
    ghosts = len(waiting) - holders
    what = " and ".join(x for x in (f"{holders} dead holder{'s' if holders != 1 else ''}" if holders else "",
                                    f"{ghosts} ghost step{'s' if ghosts != 1 else ''}" if ghosts else "") if x)
    first = sorted(waiting, key=lambda w: -(w["minutes"] if w["minutes"] is not None else float("inf")))[0]
    details = [line(w) for w in waiting[:10]] + off + tail
    if worst > RED_AFTER_MIN:
        return {"status": "error",
                "summary": f"{what} not cleared for over {RED_AFTER_MIN} min: {line(first)} The watchdog should have cleared it; nothing else starts or relaunches until it does.",
                "details": details + [f"Check '{HOST_PASS_ID}' above it: when the host pass is not running, nothing clears the line.{last}"]}
    return {"status": "warn", "summary": f"{what} waiting to be cleared by the watchdog: {line(first)}", "details": details}


# ------------------------------------------------------------------ registration

_done = False


def ensure() -> bool:
    """Registers both items once the systems check provides axf.health@1 (plugins load in any order)."""
    global _done
    if _done:
        return True
    reg = plugin_services.get(CAPABILITY)
    if reg is None:
        return False
    try:
        reg.register({"id": HOST_PASS_ID, "label": "Build recovery watchdog: host pass is fresh", "service": "vps", "order": 55,
                      "severity": "error", "interval": 180, "run": host_pass_probe,
                      "breaks": "Nothing clears a failed build from the active place or resets a step that says building with no session: the pipeline can stand still with every slot free.",
                      "fix": {"type": "action", "label": "Restart the recovery watchdog's timer"},
                      "autoFix": {"label": "Restart the build recovery watchdog's timer", "run": lambda: host_pass_autofix(getattr(reg, "vps_run", None))},
                      "instructions": [f"On the VPS: {FIX_COMMAND}", "Settings → Plugins → Watchdog shows the rule, its settings and what was cleared."]}, OWNER)
        reg.register({"id": DEAD_LINE_ID, "label": "Nothing dead holds the line", "service": "vps", "order": 55,
                      "severity": "error", "interval": 180, "run": dead_line_probe,
                      "breaks": "A failed build holds the active place, or a step says building with no session: the dispatcher launches nothing while builds wait.",
                      "instructions": ["The watchdog pass clears these by itself and sends a phone alert each time.",
                                       f"If this stays red, the pass is not running: see '{HOST_PASS_ID}' and its Auto fix."]}, OWNER)
    except Exception:  # noqa: BLE001 — the watchdog works without its health items
        return False
    _done = True
    return True
