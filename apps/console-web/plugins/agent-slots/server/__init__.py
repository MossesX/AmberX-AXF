"""Server part of the agent cap (agent-slots@1). Mounted at /api/plugins/agent-slots/.

The console adds the console-token check (every method) and the 404 while disabled. Every read and change goes through
framework/cli/agent-slots.mjs, so the VPS launcher (deploy/claude-headless.sh), the swarm and the console share one store
and one set of rules (the store is in the hub's shared data, mounted in this container at /projects). Nothing here
starts a session: the queue starts itself on the VPS when a slot frees.

Routes: GET status · GET/PUT settings · POST queue/{id}/up · POST queue/{id}/cancel · GET/PUT hard-limit.

Hard build limit (build-limit@1, framework/cli/build-limit.mjs, Nov 12 2026): the VPS refuses the N+1st headless build
whatever the queue thinks, and runs every build in axf-builds.slice (CPU / memory caps). GET hard-limit = the limit, live
usage (the host's snapshot, refreshed every 30 s by the enforcer timer) and the slice; anyone with the console token reads
it (REST, MCP, CLI, voice). PUT hard-limit = Brett only: his own signed-in console session (axf_user.admin), never the
console token that sessions, MCP and voice use.
Emergency slots (Nov 20 2026): the hard limit carries a second pool (`emergency` { live, max, free, builds }) for the
builds Brett sent to emergency; it is counted apart from maxBuilds and sized by `emergencySlots` (default 2, Brett only).
Capability axf.agent-slots@1: status() for other plugins. Registers the systems-check item `agent-slots-memory` on
axf.health@1 (memory guard tripping often, swap in use for long).
"""
from __future__ import annotations

import json
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import plugin_services

router = APIRouter()
FOLDER = Path(__file__).resolve().parents[1].name
SELF = "axf.agent-slots@1"
HEALTH_CAP = "axf.health@1"
HEALTH_ID = "agent-slots-memory"
ROOT = Path(__file__).resolve().parents[5]  # the repo root (/axf in the console image)
CLI = ROOT / "framework" / "cli" / "agent-slots.mjs"
LIMIT_CLI = ROOT / "framework" / "cli" / "build-limit.mjs"
LIMIT_KEYS = {"maxBuilds", "emergencySlots", "cpuQuotaPct", "memoryMaxGb", "memoryHighGb", "tasksMax", "dockerCpus", "dockerMemoryGb", "dockerImages", "reserveSec", "setupSec"}
ID = re.compile(r"^[A-Za-z0-9-]{1,80}$")
# maxAgents is retired: Builds at once is the one key, build-limit.json maxBuilds (PUT hard-limit); settings still carry it to read.
RETIRED_KEYS = {"maxAgents": "Builds at once is one setting now: PUT hard-limit {maxBuilds} (Brett only, Settings → Plugins → Agent cap)"}
CACHE_S = 3
_cache: dict[str, Any] = {"at": 0.0, "value": None}
_lock = threading.Lock()


def _run(*args: str, timeout: int = 20) -> tuple[int, str, str]:
    p = subprocess.run(["node", str(CLI), *args], cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout.strip(), p.stderr.strip()


_keys: set[str] = set()


def setting_keys() -> set[str]:
    """The names of the engine's settings, asked of the engine (`agent-slots.mjs keys`): one true source, so this
    server keeps no list of its own. Remembered once read; empty when the engine cannot be asked."""
    global _keys
    if not _keys:
        code, out, _ = _run("keys", "--json")
        try:
            got = json.loads(out) if code == 0 and out else []
        except json.JSONDecodeError:
            got = []
        _keys = {k for k in got if isinstance(k, str)}
    return _keys


def status(fresh: bool = False) -> dict[str, Any]:
    """The cap, what holds a slot, the queue, the heavy lock, memory (cached 3 s: the banner polls every 4 s)."""
    with _lock:
        if not fresh and _cache["value"] is not None and time.time() - _cache["at"] < CACHE_S:
            return _cache["value"]
        try:
            code, out, err = _run("status", "--json", "--no-sweep")
            value = json.loads(out) if code == 0 and out else {"error": (err or "no answer")[-400:]}
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as e:
            value = {"error": f"{type(e).__name__}: {e}"[:400]}
        _cache.update(at=time.time(), value=value)
        return value


def health_probe(s: dict[str, Any] | None = None, now_ms: float | None = None) -> dict[str, Any]:
    """Systems check: warn when the memory guard held starts often in the last hour, or swap stayed in use for long."""
    s = s if s is not None else status(fresh=True)
    if s.get("error"):
        return {"status": "unknown", "summary": f"Couldn't read the agent cap: {s['error']}", "details": [], "unreachable": True}
    cfg = s.get("settings") or {}
    now_ms = now_ms if now_ms is not None else time.time() * 1000
    trips = int((s.get("guard") or {}).get("tripsLastHour") or 0)
    since = (s.get("swap") or {}).get("since")
    swap_min = (now_ms - since) / 60000 if isinstance(since, (int, float)) else 0
    mem = s.get("memory") or {}
    details = [f"Slots {s.get('used', 0)}/{s.get('cap', '?')}, {s.get('queued', 0)} queued; {mem.get('availGb', '?')} GB free (floor {mem.get('floorGb', '?')} GB)."]
    hard = s.get("hard") or {}
    if hard.get("max"):
        details.append(f"Builds at once: {hard.get('live', '?')}/{hard['max']} running ({hard.get('source', '?')}).")
    problems = []
    if trips >= int(cfg.get("guardWarnTrips") or 5):
        problems.append(f"the memory guard held new sessions {trips} times in the last hour")
    if swap_min >= int(cfg.get("swapWarnMin") or 30):
        problems.append(f"swap has been in use for {int(swap_min)} min ({(s.get('swap') or {}).get('mb', 0)} MB)")
    if problems:
        return {"status": "warn", "summary": "The VPS is short of memory: " + "; ".join(problems) + ".", "details": details + [
            "Lower Builds at once or Max heavy steps (Settings → Plugins → Agent cap), or stop idle containers."]}
    if hard.get("max") and hard.get("source") == "unknown":
        return {"status": "warn", "summary": "The VPS build limit enforcer isn't reporting: the limit still refuses launches, but the console can't show live usage and stray builds aren't moved into the capped slice.",
                "details": details + ["On the VPS as root: `systemctl status axf-build-limit.timer`; if it is missing, `sudo bash /opt/axf/deploy/install-build-limit.sh`."]}
    return {"status": "ok", "summary": f"Memory fine: slots {s.get('used', 0)}/{s.get('cap', '?')}, {mem.get('availGb', '?')} GB free.", "details": details}


_health_done = False


def ensure_health() -> bool:
    """Registers the memory item on the systems check once it provides axf.health@1 (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    reg = plugin_services.get(HEALTH_CAP)
    if reg is None:
        return False
    try:
        reg.register({"id": HEALTH_ID, "label": "VPS memory for headless agents", "service": "vps", "order": 60, "severity": "warn",
                      "run": lambda: health_probe(),
                      "breaks": "New headless sessions and builds wait in the queue while memory is short; running ones slow down in swap.",
                      "instructions": ["Settings → Plugins → Agent cap: lower Builds at once / Max heavy steps, or raise the memory floor.",
                                       "On the VPS: `node framework/cli/agent-slots.mjs status` shows what holds the slots."]}, FOLDER)
    except Exception:  # noqa: BLE001 — the cap works without its health item
        return False
    _health_done = True
    return True


@router.get("/status")
def get_status() -> dict[str, Any]:
    ensure_health()
    return status()


@router.get("/settings")
def get_settings() -> dict[str, Any]:
    code, out, err = _run("settings", "--json")
    if code != 0:
        raise HTTPException(500, err[-400:] or "couldn't read the settings")
    return json.loads(out)


@router.put("/settings")
async def put_settings(request: Request) -> dict[str, Any]:
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "send a JSON object")
    keys = setting_keys()
    if not keys:
        raise HTTPException(503, "the agent cap's settings could not be read")
    patch = {k: v for k, v in body.items() if k in keys}
    retired = [k for k in body if k in RETIRED_KEYS]
    if not patch:
        raise HTTPException(400, RETIRED_KEYS[retired[0]] if retired else f"nothing to save (keys: {', '.join(sorted(keys))})")
    code, out, err = _run("set", "--json", json.dumps(patch))
    if code != 0:
        raise HTTPException(400, err[-400:] or "refused")
    _cache["value"] = None
    return json.loads(out.splitlines()[-1])


def _queue_action(action: str, qid: str) -> dict[str, Any]:
    if not ID.match(qid):
        raise HTTPException(400, "bad queue id")
    args = (action, qid, "--by", "console") if action == "cancel" else (action, qid)
    code, out, err = _run(*args)
    if code != 0:
        raise HTTPException(409, (err or out)[-400:].removeprefix("agent-slots: "))
    _cache["value"] = None
    return {"ok": True, "message": out, "status": status(fresh=True)}


@router.post("/queue/{qid}/up")
def queue_up(qid: str) -> dict[str, Any]:
    return _queue_action("up", qid)


@router.post("/queue/{qid}/cancel")
def queue_cancel(qid: str) -> dict[str, Any]:
    return _queue_action("cancel", qid)


def _limit(*args: str, timeout: int = 20) -> tuple[int, str, str]:
    p = subprocess.run(["node", str(LIMIT_CLI), *args], cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout.strip(), p.stderr.strip()


def _owner(request: Request) -> bool:
    """Brett's own signed-in session (not the console token, which sessions, MCP and voice use)."""
    user = getattr(request.state, "axf_user", None)
    return bool(user is not None and getattr(user, "admin", False))


def hard_limit() -> dict[str, Any]:
    code, out, err = _limit("status", "--json")
    if code != 0 or not out:
        return {"error": (err or "no answer")[-400:]}
    try:
        return json.loads(out)
    except json.JSONDecodeError as e:
        return {"error": f"bad answer: {e}"[:400]}


@router.get("/hard-limit")
def get_hard_limit(request: Request) -> dict[str, Any]:
    """The VPS's hard build limit: max, live usage (what really runs), what counts, the axf-builds.slice caps."""
    return {**hard_limit(), "canEdit": _owner(request)}


@router.put("/hard-limit")
async def put_hard_limit(request: Request) -> dict[str, Any]:
    """Brett only: change the hard build limit or the slice / docker caps (his signed-in console, not the console token)."""
    if not _owner(request):
        raise HTTPException(403, "Only Brett sets Builds at once and the VPS build limits, from his own signed-in console (Settings → Plugins → Agent cap). Sessions, MCP and voice can read it.")
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "send a JSON object")
    patch = {k: v for k, v in body.items() if k in LIMIT_KEYS}
    if not patch:
        raise HTTPException(400, f"nothing to save (keys: {', '.join(sorted(LIMIT_KEYS))})")
    user = getattr(request.state, "axf_user", None)
    who = str(getattr(user, "name", "") or getattr(user, "email", "") or "brett")[:60]
    code, out, err = _limit("set", "--json", json.dumps(patch), "--from-console", "--by", who)
    if code != 0:
        raise HTTPException(400, (err or out)[-400:].removeprefix("build-limit: ") or "refused")
    _cache["value"] = None
    return {**hard_limit(), "canEdit": True, "saved": json.loads(out.splitlines()[-1])}


class Service:
    """axf.agent-slots@1"""
    version = 1

    def status(self) -> dict[str, Any]:
        return status()

    def hard_limit(self) -> dict[str, Any]:
        return hard_limit()


plugin_services.provide(SELF, Service(), FOLDER)
ensure_health()
