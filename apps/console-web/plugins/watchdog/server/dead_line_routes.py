"""Watchdog, the "nothing dead may hold the line" rule on the console. Mounted at /api/plugins/watchdog/.

Brett, Dec 5 2026: "you need to fix it. Put a rule in the VPS in the watchdog so it doesn't happen again."

  GET  dead-line            the rule now: on/off, the thresholds, the last host pass (and whether it is stale), the
                            build that holds the active place and whether it is a dead holder, the ghost steps now
  GET  dead-line/cleared    the cleared log, newest first, paged (?limit=&offset=&kind=&build=)
  POST dead-line/run        one dead-line pass now through the watchdog pass CLI (watchdog.mjs run): it does what the
                            host's timer does every minute, nothing more
  PUT  dead-line/settings   the switch and the thresholds (enabled, deadHolderMinutes, ghostStepMinutes,
                            intervalMin, alert); anyone with console access, not owner-only

Every read goes through the console's data layer (server/data_store.py, the plugin's lifecycle dataDir):
  settings.json             the settings document (flat watchdog.deadLine.<key> keys, or under `values`)
  dead-line.json            watchdog-dead-line@1: the last pass (written by the stage in each host pass)
  dead-line-cleared.jsonl   one watchdog-cleared@1 row per clear
The pass itself is the Watchdog plugin's dead-line stage (../dead-line-pass.mjs), run by the build watchdog's host pass;
these routes never clear anything themselves.
"""
from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import data_store

router = APIRouter()

FOLDER = "watchdog"
HERE = Path(__file__).resolve().parent.parent
CLI = HERE / "watchdog.mjs"
ROOT = HERE.parents[2]
SETTINGS_FILE = "settings.json"
STATE_FILE = "dead-line.json"
CLEARED_FILE = "dead-line-cleared.jsonl"
PREFIX = "watchdog.deadLine."
# The settings this API changes: the switch, the thresholds and the alert switch (settings.json in the plugin folder).
SETTINGS: dict[str, dict[str, Any]] = {
    "enabled": {"type": "boolean", "default": True},
    "deadHolderMinutes": {"type": "integer", "default": 5, "min": 1, "max": 120},
    "ghostStepMinutes": {"type": "integer", "default": 5, "min": 1, "max": 120},
    "intervalMin": {"type": "integer", "default": 1, "min": 1, "max": 60},
    "alert": {"type": "boolean", "default": True},
}
# The host pass runs every cron minute (intervalMin); older than two periods, and never under this, reads as stale.
STALE_FLOOR_MIN = 5
PAGE_DEFAULT = 50
PAGE_MAX = 500
CLEARED_KINDS = ("dead-holder", "ghost-step")
RUN_TIMEOUT_S = 300
MAX_BODY = 16_384


def _data() -> data_store.PluginData:
    return data_store.plugin(FOLDER)


def _err(e: Exception) -> str:
    return str(getattr(e, "message", None) or e)[:300]


def _pick(doc: Any, key: str) -> Any:
    """A setting from the document: flat `watchdog.deadLine.<key>`, under `values` / `settings`, or `{value: …}`."""
    if not isinstance(doc, dict):
        return None
    for d in (doc, doc.get("values"), doc.get("settings")):
        if not isinstance(d, dict):
            continue
        for k in (PREFIX + key, key):
            if k in d:
                v = d[k]
                return v.get("value") if isinstance(v, dict) and "value" in v else v
    return None


def _bool(v: Any, default: bool | None) -> bool | None:
    if v in (True, "true", "on", 1, "1", "yes"):
        return True
    if v in (False, "false", "off", 0, "0", "no"):
        return False
    return default


def _int(v: Any, spec: dict[str, Any]) -> int:
    try:
        n = int(v) if isinstance(v, (int, float, str)) and not isinstance(v, bool) and str(v).strip() else None
    except ValueError:
        n = None
    return n if n is not None and spec["min"] <= n <= spec["max"] else spec["default"]


def read_settings() -> dict[str, Any]:
    """The rule's settings; a missing or unreadable key reads as its default."""
    doc = _data().read_json(SETTINGS_FILE, {}) or {}
    return {k: (_bool(_pick(doc, k), s["default"]) if s["type"] == "boolean" else _int(_pick(doc, k), s)) for k, s in SETTINGS.items()}


def _parse_iso(v: Any) -> float | None:
    if not isinstance(v, str) or not v:
        return None
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).astimezone(timezone.utc).timestamp()
    except ValueError:
        return None


def _ghost(g: Any) -> dict[str, Any] | None:
    if not isinstance(g, dict) or not g.get("buildId"):
        return None
    out = {"buildId": str(g["buildId"])[:120], "stepId": str(g.get("stepId") or "")[:40],
           "minutesDead": g.get("minutesDead") if isinstance(g.get("minutesDead"), (int, float)) else None}
    for k in ("session", "reason"):
        if g.get(k):
            out[k] = str(g[k])[:300]
    return out


def dead_line_state(now: float | None = None) -> dict[str, Any]:
    """The rule now, from the settings and the last pass's state file."""
    now = time.time() if now is None else now
    s = read_settings()
    st = _data().read_json(STATE_FILE, None)
    st = st if isinstance(st, dict) else {}
    last = st.get("lastHostPassAt") or st.get("lastPassAt") or ""
    t = _parse_iso(last)
    age = round((now - t) / 60, 1) if t is not None else None
    stale_after = max(STALE_FLOOR_MIN, 2 * s["intervalMin"])
    a = st.get("active") if isinstance(st.get("active"), dict) else None
    active = {"buildId": str(a.get("buildId") or "")[:120], "dead": bool(a.get("dead")), "action": str(a.get("action") or "none")[:40],
              "reason": str(a.get("reason") or "")[:600]} if a and a.get("buildId") else None
    ghosts = [g for g in (_ghost(x) for x in (st.get("ghosts") or [])) if g]
    pending = [p for p in (st.get("pending") or []) if isinstance(p, dict)]
    return {
        "$axf": "watchdog-dead-line-state@1",
        "enabled": s["enabled"], "deadHolderMinutes": s["deadHolderMinutes"], "ghostStepMinutes": s["ghostStepMinutes"],
        "intervalMin": s["intervalMin"], "alert": s["alert"],
        "lastHostPassAt": last, "hostPassAgeMin": age, "hostPassStale": age is None or age > stale_after, "staleAfterMin": stale_after,
        "passes": int(st.get("passes") or 0), "active": active, "ghosts": ghosts, "pending": pending,
        "lastCleared": st.get("lastCleared") or "", "clearedCount": int(st.get("clearedCount") or 0),
        "unreadable": [str(u)[:300] for u in (st.get("unreadable") or [])], "errors": [str(e)[:300] for e in (st.get("errors") or [])],
    }


def read_cleared() -> list[dict[str, Any]]:
    """Every row of the cleared log, newest first (a torn line is skipped)."""
    text = _data().read_text(CLEARED_FILE, "") or ""
    rows: list[dict[str, Any]] = []
    for line in reversed(text.splitlines()):
        line = line.strip()
        if not line:
            continue
        try:
            r = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(r, dict):
            rows.append(r)
    rows.sort(key=lambda r: str(r.get("at") or ""), reverse=True)  # stable: same-moment rows keep newest-appended first
    return rows


def _who(request: Request) -> str:
    u = getattr(request.state, "axf_user", None)
    name = getattr(u, "name", None) or (u.get("name") if isinstance(u, dict) else None)
    return f"console:{str(name)[:40]}" if name and name != "console-token" else "console"


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(413, "body too large")
    if not raw.strip():
        return {}
    try:
        body = json.loads(raw)
    except json.JSONDecodeError:
        raise HTTPException(400, "the body is not JSON") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "the body is a JSON object")
    return body


def _input(body: dict[str, Any]) -> dict[str, Any]:
    """The plugin-commands body ({input, by, reason}) or a page's plain object."""
    inner = body.get("input")
    return inner if isinstance(inner, dict) else {k: v for k, v in body.items() if k not in ("by", "reason")}


@router.get("/dead-line")
def get_dead_line() -> dict[str, Any]:
    """The 'nothing dead may hold the line' rule now: whether it is on, the dead-holder and ghost-step thresholds in minutes, when the build watchdog's host pass last ran it (and whether that is stale), the build that holds the active place and whether it is a dead holder (failed, or no diff against main) with what will be done, and every step marked building with no live session. Say 'is anything dead holding the line' or 'watchdog dead line status'."""
    try:
        return dead_line_state()
    except data_store.DataStoreError as e:
        raise HTTPException(503, f"the watchdog's data could not be read: {_err(e)}") from None


@router.get("/dead-line/cleared")
def get_dead_line_cleared(limit: int = PAGE_DEFAULT, offset: int = 0, kind: str = "", build: str = "") -> dict[str, Any]:
    """What the dead-line rule cleared, newest first, paged: when, the kind (dead-holder or ghost-step), the build and step, what was done (close-landed, step-aside, reset-relaunch) and why. Filters: kind, build; limit (1-500, default 50) and offset. Say 'what did the watchdog clear' or 'show the dead line log'."""
    if kind and kind not in CLEARED_KINDS:
        raise HTTPException(400, f"kind is one of {', '.join(CLEARED_KINDS)}")
    limit = max(1, min(PAGE_MAX, int(limit)))
    offset = max(0, int(offset))
    try:
        rows = read_cleared()
    except data_store.DataStoreError as e:
        raise HTTPException(503, f"the cleared log could not be read: {_err(e)}") from None
    if kind:
        rows = [r for r in rows if r.get("kind") == kind]
    if build:
        rows = [r for r in rows if r.get("buildId") == build]
    page = rows[offset:offset + limit]
    return {"$axf": "watchdog-cleared-list@1", "rows": page, "total": len(rows), "limit": limit, "offset": offset,
            "next": offset + limit if offset + limit < len(rows) else None}


@router.post("/dead-line/run")
async def run_dead_line(request: Request) -> dict[str, Any]:
    """Run the dead-line stage now, the same pass the build watchdog's host timer runs every minute: a dead holder past its threshold gives up the active place (closed as already landed when its branch has no diff against main, stepped aside when failed) and a ghost building step is reset for the dispatcher to relaunch, each logged and sent to the phone. Nothing beyond what the timer does. Run inside the console container it cannot see host sessions, so ghost steps are left to the host pass. Say 'run the watchdog dead line now'."""
    body = await _body(request)
    by = str(body.get("by") or _who(request))[:80]
    if not CLI.is_file():
        raise HTTPException(404, "the watchdog pass is not installed yet")
    env = {**os.environ, "AXF_ACTOR": by, "AXF_WATCHDOG_IN_CONSOLE": "1"}
    try:
        p = subprocess.run(["node", str(CLI), "run", "--by", by, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=RUN_TIMEOUT_S, env=env)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "the watchdog pass took too long") from None
    except OSError as e:
        raise HTTPException(500, _err(e)) from None
    try:
        result = json.loads(p.stdout)
    except json.JSONDecodeError:
        msg = (p.stderr or p.stdout or "no output").strip()[-400:]
        raise HTTPException(400 if p.returncode == 2 else 500, msg) from None
    return {"ok": p.returncode == 0, "result": result, "state": dead_line_state()}


@router.put("/dead-line/settings")
async def put_dead_line_settings(request: Request) -> dict[str, Any]:
    """Change the dead-line rule's settings: enabled (the switch: off = the pass clears nothing), deadHolderMinutes (1-120: how long a failed or empty build may hold the active place), ghostStepMinutes (1-120: how long a step may say building with no live session), intervalMin (1-60: how often the pass runs it) and alert (a phone alert per clear). Short names or the full watchdog.deadLine.<key> names. Any console user may change them. Answers every setting after the change. Say 'set the watchdog ghost step threshold to 10 minutes'."""
    body = await _body(request)
    patch = _input(body)
    if not patch:
        raise HTTPException(400, f"nothing to change ({', '.join(SETTINGS)})")
    clean: dict[str, Any] = {}
    for k, v in patch.items():
        short = str(k).removeprefix(PREFIX)
        spec = SETTINGS.get(short)
        if spec is None:
            raise HTTPException(400, f"no dead-line setting {k!r} ({', '.join(SETTINGS)})")
        if spec["type"] == "boolean":
            b = _bool(v, None)
            if b is None:
                raise HTTPException(400, f"{short} is on or off")
            clean[PREFIX + short] = b
        else:
            if isinstance(v, bool) or not isinstance(v, (int, float, str)):
                raise HTTPException(400, f"{short} is a whole number of minutes, {spec['min']} to {spec['max']}")
            try:
                f = float(v)
            except ValueError:
                raise HTTPException(400, f"{short} is a whole number of minutes, {spec['min']} to {spec['max']}") from None
            if not f.is_integer() or not spec["min"] <= f <= spec["max"]:
                raise HTTPException(400, f"{short} is a whole number of minutes, {spec['min']} to {spec['max']}")
            clean[PREFIX + short] = int(f)
    d = _data()
    try:
        doc = d.read_json(SETTINGS_FILE, {}) or {}
        doc = doc if isinstance(doc, dict) else {}
        into = doc["values"] if isinstance(doc.get("values"), dict) else doc
        for k in clean:  # one home per key: a copy elsewhere in the document would shadow the new value
            for place in (doc, doc.get("values"), doc.get("settings")):
                if isinstance(place, dict):
                    place.pop(k, None)
                    place.pop(k.removeprefix(PREFIX), None)
        into.update(clean)
        doc["updatedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        doc["updatedBy"] = str(body.get("by") or _who(request))[:80]
        d.write_json(SETTINGS_FILE, doc, indent=1)
    except data_store.DataStoreError as e:
        raise HTTPException(503, f"the settings could not be saved: {_err(e)}") from None
    return {"ok": True, "settings": read_settings()}
