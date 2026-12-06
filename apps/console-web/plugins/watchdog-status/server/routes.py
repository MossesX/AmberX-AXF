"""Watchdog status routes (watchdog-status@1): every watcher of the pipeline in one read, and one pass of a watcher now.

    GET  /status          the watchdog-status@1 document: { at, watchers: [{ id, label, every, lastPassAt, lastResult,
                          lastLine, issues, actions, stale, staleAfterMin, state, source }], standingSessions:
                          [{ id, pattern, running }], stuck: [{ build, status, minutes, why }] }
    POST /run/{watcher}   { confirm: true, by? } → one pass of that watcher now (pipeline-layer2, session-watchdog,
                          audit, recovery, claude-loop). Without confirm: 428 confirm_required. `yes: true` is the
                          same as confirm (the `axf` command line keeps --confirm for itself).

Both are thin calls into the plugin's status.mjs (the one reader; the CLI prints the same document), so REST, the MCP
tools and `axf watchdog-status …` answer alike. The status is never an error: when the reader itself cannot run, the
answer is the same document with every watcher `never` and stale, and `error` says why.

The stuck-build watch (StuckWatch): every few minutes the same document is read and each build on its `stuck` list
raises one alert the first time it is seen there (alert key watchdog-status:stuck:<build>:<status>, notify type
watchdog-status.stuck, pushed to the phone); the alert is resolved when the build moves. The list is this plugin's own
reading of the builds store, so it still speaks when a watchdog is blind. What was already said is kept in memory
only: after a restart the alert hub's own one-alert-per-key rule keeps a standing alert from being pushed again.

Env: AXF_WATCHDOG_STATUS_CLI (another status.mjs; tests), AXF_WATCHDOG_STATUS_WATCH_S (seconds between passes,
default 300), AXF_WATCHDOG_STATUS_NO_WATCH=1 (no watch).
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

router = APIRouter()
FOLDER = "watchdog-status"
SCHEMA = "watchdog-status@1"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
NOTIFY = "axf.notify@1"
ALERT_SOURCE = "watchdog-status"
ALERT_LINK = "#/watchdog-status"
TYPE_STUCK = "watchdog-status.stuck"
CACHE_S = 5.0  # a screen that polls every few seconds costs one read
WATCH_DEFAULT_S = 300.0
# The watchers of watchdog-status@1, in the order the document lists them (status.mjs WATCHERS is the full table).
WATCHERS: tuple[tuple[str, str, str, int], ...] = (
    ("pipeline-layer2", "Pipeline watchdog (layer 2)", "every minute", 5),
    ("session-watchdog", "Session watchdog", "every 20 minutes", 45),
    ("audit", "Watchdog audits", "at :17 and :47 every hour", 45),
    ("recovery", "Recovery watchdog", "every minute", 10),
    ("claude-loop", "Overnight check-in", "every 30 minutes", 45),
)
WATCHER_IDS = tuple(w[0] for w in WATCHERS)
RUN_STATUS = {"not_found": 404, "invalid": 400, "confirm": 428, "failed": 502, "unavailable": 503}

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "value": None}


def cli() -> Path:
    return Path(os.environ.get("AXF_WATCHDOG_STATUS_CLI") or HERE.parent / "status.mjs")


def node(*args: str, timeout: int = 60) -> dict[str, Any] | None:
    """One status.mjs command → its JSON answer, or None when it could not run or said nothing readable."""
    try:
        p = subprocess.run(["node", str(cli()), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        return None
    return out if isinstance(out, dict) else None


def unread(why: str) -> dict[str, Any]:
    """The document when the reader itself could not run: every watcher never passed as far as anyone can tell."""
    return {
        "$axf": SCHEMA, "at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "watchers": [{"id": i, "label": label, "every": every, "lastPassAt": "", "lastResult": "never", "lastLine": "", "issues": None,
                      "actions": None, "stale": True, "staleAfterMin": after, "state": "unknown", "source": "none"} for i, label, every, after in WATCHERS],
        "standingSessions": [], "stuck": [], "error": why,
    }


def read_status(fresh: bool = False) -> dict[str, Any]:
    """The watchdog-status@1 document, cached for a few seconds. Never raises."""
    with _lock:
        if not fresh and _cache["value"] is not None and time.monotonic() - _cache["at"] < CACHE_S:
            return _cache["value"]
    out = node("status")
    doc = out if out and isinstance(out.get("watchers"), list) else unread("the watchdog status reader could not run")
    with _lock:
        _cache.update(at=time.monotonic(), value=doc)
    return doc


def run_watcher(watcher: str, by: str, confirm: bool) -> dict[str, Any]:
    """One pass of a watcher now → status.mjs run's answer ({ ok, watcher, service, say, requested? } or its refusal)."""
    if watcher not in WATCHER_IDS:
        return {"ok": False, "code": "not_found", "why": f"no watcher is called that ({', '.join(WATCHER_IDS)})"}
    if confirm is not True:
        return {"ok": False, "code": "confirm", "why": "running a watcher now needs confirm: true", "watcher": watcher}
    out = node("run", watcher, "--yes", "--by", by[:80] or "api", timeout=120)
    if out is None:
        return {"ok": False, "code": "unavailable", "why": "the pass could not be started", "watcher": watcher}
    with _lock:
        _cache["value"] = None  # the next read shows the new pass
    return out


# ── the stuck-build watch ─────────────────────────────────────────────

def stuck_key(row: dict[str, Any]) -> str:
    return f"{ALERT_SOURCE}:stuck:{row.get('build')}:{row.get('status')}"[:200]


def raise_stuck(row: dict[str, Any]) -> bool:
    """Into the console's alert hub, which asks axf.notify@1 where it may go. False when it was not raised."""
    try:
        import console_context as cx
        import plugin_services
        gate = plugin_services.get(NOTIFY)
        if gate is not None and callable(getattr(gate, "allowed", None)) and not gate.allowed(TYPE_STUCK, "banner") and not gate.allowed(TYPE_STUCK, "amberx"):
            return False
        build, status, minutes = str(row.get("build")), str(row.get("status")), int(row.get("minutes") or 0)
        cx.raise_alert({"source": ALERT_SOURCE, "key": stuck_key(row), "severity": "error",
                        "title": f"Build stuck: {build} at {status} for {minutes} min"[:160],
                        "body": f"{build} has stood at {status} for {minutes} minutes: {row.get('why') or 'nothing moved it'}. Open Builds → Watchdog status."[:600],
                        "link": ALERT_LINK, "meta": {"type": TYPE_STUCK, "kind": TYPE_STUCK, "build": build, "status": status}})
        return True
    except Exception:  # noqa: BLE001 — an alert that can't be raised never fails the pass
        return False


def resolve_stuck(keys: list[str]) -> None:
    try:
        import console_context as cx
        cx.resolve_alerts(keys)
    except Exception:  # noqa: BLE001
        pass


class StuckWatch:
    """Reads the status every few minutes; a build on the stuck list is said once, and unsaid when it moves."""

    def __init__(self) -> None:
        self.said: set[str] = set()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()

    def once(self, doc: dict[str, Any] | None = None) -> dict[str, list[str]]:
        """One pass → { raised: [key], resolved: [key] }. A document that could not be read changes nothing."""
        doc = read_status(fresh=True) if doc is None else doc
        if doc.get("error"):
            return {"raised": [], "resolved": []}
        rows = [r for r in doc.get("stuck") or [] if isinstance(r, dict) and r.get("build")]
        now = {stuck_key(r) for r in rows}
        raised = [stuck_key(r) for r in rows if stuck_key(r) not in self.said and raise_stuck(r)]
        self.said |= set(raised)
        gone = sorted(self.said - now)
        if gone:
            resolve_stuck(gone)
            self.said -= set(gone)
        return {"raised": raised, "resolved": gone}

    def _loop(self) -> None:
        try:
            every = max(30.0, float(os.environ.get("AXF_WATCHDOG_STATUS_WATCH_S") or WATCH_DEFAULT_S))
        except ValueError:
            every = WATCH_DEFAULT_S
        self._stop.wait(60.0)  # the alert hub is wired after the plugins load
        while not self._stop.is_set():
            try:
                self.once()
            except Exception:  # noqa: BLE001 — the watch outlives a bad pass
                pass
            self._stop.wait(every)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="watchdog-status-stuck", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()


WATCH = StuckWatch()


# ── routes ────────────────────────────────────────────────────────────

def _by(request: Request, body: dict[str, Any]) -> str:
    """Who asks: the signed-in console user when there is one, else what the caller says (the CLI, an agent)."""
    user = getattr(request.state, "axf_user", None)
    who = str(getattr(user, "name", "") or getattr(user, "email", "") or "") if user is not None else ""
    return f"console:{who}" if who else str(body.get("by") or "api")


@router.get("/status")
def get_status() -> dict[str, Any]:
    """Every pipeline watcher in one read: when each last passed, whether that pass was ok or failed, its last log line, issues and actions, and whether it has gone quiet (stale); plus the standing sessions and the builds that stand still."""
    return read_status()


@router.post("/run/{watcher}")
async def post_run(watcher: str, request: Request) -> Any:
    """Run one pass of a watcher now (pipeline-layer2, session-watchdog, audit, recovery, claude-loop). Needs confirm: true."""
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 — no body is an empty request
        body = {}
    if not isinstance(body, dict):
        body = {}
    out = run_watcher(watcher, _by(request, body), body.get("confirm") is True or body.get("yes") is True)
    if out.get("ok"):
        return out
    code = str(out.get("code") or "failed")
    if code == "confirm":
        return JSONResponse({"ok": False, "code": "confirm_required", "watcher": watcher,
                             "message": f"Running {watcher} now starts a pass on the VPS: send the same request with confirm: true."}, status_code=428)
    raise HTTPException(RUN_STATUS.get(code, 502), out.get("why") or "the pass was refused")
