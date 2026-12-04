"""Server part of the agent cap (agent-slots@1). Mounted at /api/plugins/agent-slots/.

The console adds the console-token check (every method) and the 404 while disabled. Every read and change goes through
framework/cli/agent-slots.mjs, so the VPS launcher (deploy/claude-headless.sh), the swarm and the console share one store
and one set of rules (the store is in the hub's shared data, mounted in this container at /projects). Nothing here
starts a session: the queue starts itself on the VPS when a slot frees.

Routes: GET status (the engine's status plus `view`: every slot, the queue with why each waits, the pipeline's stop) · GET/PUT settings · POST queue/{id}/up · POST queue/{id}/cancel · GET/PUT hard-limit.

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


WAIT_LABEL = {"stopped": "Pipeline stopped", "main-hold": "Main hold", "clash": "Clash", "account": "No account", "cap": "Waiting for a slot",
              "memory": "Waiting for memory", "other": "Waiting"}
_CLASH = re.compile(r"clash(?:es)? with (?:build )?[`'\"]?([A-Za-z0-9._/-]+)", re.I)
_MODEL = re.compile(r"\b(fable|opus|sonnet|haiku)\b", re.I)


def _str(v: Any, n: int = 200) -> str:
    return str(v)[:n] if isinstance(v, (str, int, float)) and not isinstance(v, bool) else ""


def _dict(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _list(v: Any) -> list[Any]:
    return v if isinstance(v, list) else []


def _int(v: Any, dflt: int = 0) -> int:
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return dflt


def pipeline_state(s: dict[str, Any]) -> dict[str, Any]:
    """Whether the pipeline is stopped and whether main is held, from whichever shape the status carries:
    `pipeline` { stopped, by, at, reason } or a bare `stopped` / `pipelineStopped`, and `mainHold` (object or bool)."""
    p = _dict(s.get("pipeline"))
    raw = p.get("stopped", s.get("pipelineStopped", s.get("stopped")))
    stop = _dict(raw)
    stopped = bool(stop.get("stopped", True)) if stop else bool(raw)
    hold_raw = s.get("mainHold", p.get("mainHold"))
    hold = _dict(hold_raw)
    return {
        "stopped": stopped,
        "by": _str(stop.get("by") or p.get("stoppedBy") or p.get("by"), 80) if stopped else "",
        "at": _str(stop.get("at") or p.get("stoppedAt") or p.get("at"), 40) if stopped else "",
        "reason": _str(stop.get("reason") or p.get("reason") or p.get("why"), 300) if stopped else "",
        "mainHold": {"held": True, "reason": _str(hold.get("reason"), 300), "since": _str(hold.get("since"), 40),
                     "builds": [_str(b, 120) for b in _list(hold.get("builds")) if _str(b)]} if (hold.get("held", True) if hold else bool(hold_raw)) else None,
    }


def wait_of(q: dict[str, Any], pipe: dict[str, Any], free: int) -> dict[str, Any]:
    """Why a queue entry waits: { kind, label, detail, clashWith?, model? }. Explicit fields win (`wait` object or kind,
    `waitReason`, `reason`, `clashWith`, `mainHold`, `noAccount`); a free-text `why` is read for the clash build, the
    model and a main hold; otherwise the pipeline's stop or hold, then the slot cap. Unknown shapes never fail."""
    w = _dict(q.get("wait"))
    why = _str(w.get("why") or w.get("detail") or q.get("why") or q.get("waitWhy") or (q.get("wait") if isinstance(q.get("wait"), str) else ""), 300)
    kind = _str(w.get("kind") or w.get("reason") or q.get("waitReason") or q.get("reason"), 40).lower().replace("_", "-")
    clash = _str(w.get("clashWith") or w.get("build") or q.get("clashWith") or q.get("blockedBy"), 120)
    model = _str(w.get("model") or q.get("model"), 40)
    if kind in ("main", "mainhold", "hold", "held"):
        kind = "main-hold"
    elif kind in ("no-account", "noaccount", "accounts", "limit", "usage"):
        kind = "account"
    elif kind in ("clashes", "files", "file-clash"):
        kind = "clash"
    elif kind in ("stop", "paused"):
        kind = "stopped"
    if kind not in ("stopped", "main-hold", "clash", "account"):
        low = why.lower()
        if clash or q.get("clash") or "clash" in low:
            kind = "clash"
        elif q.get("noAccount") or "no account" in low or "waiting for an account" in low:
            kind = "account"
        elif q.get("mainHold") or "main is red" in low or "main hold" in low:
            kind = "main-hold"
        elif "stopped" in low or pipe["stopped"]:
            kind = "stopped"
        elif pipe["mainHold"] and (not pipe["mainHold"]["builds"] or (q.get("build") or q.get("name")) in pipe["mainHold"]["builds"]):
            kind = "main-hold"
        elif kind in ("cap", "memory"):
            pass
        elif why and _int(q.get("position"), 1) <= free:
            kind = "other"
        else:
            kind = "cap"
    if kind == "clash" and not clash:
        m = _CLASH.search(why)
        clash = m.group(1).rstrip(".,;:)") if m else ""
    if kind == "account" and not model:
        m = _MODEL.search(why)
        model = m.group(1).capitalize() if m else ""
    if kind == "clash":
        label = f"Clashes with {clash}" if clash else "Clashes with a running build"
    elif kind == "account":
        label = f"No account for {model}" if model else "No account for its model"
    elif kind == "main-hold":
        label = "Main hold: main is red"
    elif kind == "stopped":
        label = "Pipeline stopped"
    else:
        label = WAIT_LABEL[kind]
    detail = why
    if not detail and kind == "main-hold":
        detail = (pipe["mainHold"] or {}).get("reason", "")
    if not detail and kind == "stopped":
        detail = pipe["reason"]
    return {"kind": kind, "label": label, "detail": detail, **({"clashWith": clash} if clash else {}), **({"model": model} if model else {})}


def slot_view(s: dict[str, Any]) -> dict[str, Any]:
    """Every slot (the ordinary pool, then the emergency pool), what holds each (build, step, account, since), the queue
    with the reason each entry waits, and the pipeline's stop / main hold. Built from `agent-slots.mjs status` and
    tolerant of any missing field: a slot past the cap (the cap was lowered under running work) is shown, marked over."""
    pipe = pipeline_state(s)
    em = _dict(s.get("emergency"))
    caps = {"builds": _int(s.get("cap")), "emergency": _int(em.get("cap"), _int(_dict(s.get("settings")).get("emergencySlots")))}
    holders: dict[str, list[dict[str, Any]]] = {"builds": [], "emergency": []}
    for r in _list(s.get("running")):
        if isinstance(r, dict) and _str(r.get("state")) in ("running", "starting", ""):
            holders["emergency" if r.get("pool") == "emergency" else "builds"].append(r)
    slots = []
    for pool in ("builds", "emergency"):
        rows = holders[pool]
        for i in range(max(caps[pool], len(rows))):
            r = rows[i] if i < len(rows) else None
            base = {"key": f"{pool}-{i + 1}", "pool": pool, "n": i + 1, "emergency": pool == "emergency", "over": i >= caps[pool]}
            if r is None:
                slots.append({**base, "state": "free"})
                continue
            slots.append({**base, "state": _str(r.get("state"), 20) or "running", "id": _str(r.get("id"), 80), "name": _str(r.get("name"), 160),
                          "build": _str(r.get("build") or r.get("name"), 160), "step": _str(r.get("step"), 40), "account": _str(r.get("account"), 60),
                          "model": _str(r.get("model"), 40), "session": _str(r.get("session"), 120), "kind": _str(r.get("kind"), 20),
                          "since": _str(r.get("startedAt") or r.get("enqueuedAt"), 40), "priority": _str(r.get("priority"), 20)})
    free = {p: max(0, caps[p] - len(holders[p])) for p in caps}
    queue = []
    for q in _list(s.get("queue")):
        if not isinstance(q, dict):
            continue
        pool = "emergency" if q.get("pool") == "emergency" else "builds"
        queue.append({"id": _str(q.get("id"), 80), "name": _str(q.get("name"), 160), "build": _str(q.get("build") or q.get("name"), 160),
                      "step": _str(q.get("step"), 40), "model": _str(q.get("model"), 40), "kind": _str(q.get("kind"), 20), "by": _str(q.get("by"), 80),
                      "priority": _str(q.get("priority"), 20) or "normal", "position": _int(q.get("position"), len(queue) + 1), "pool": pool,
                      "emergency": pool == "emergency", "since": _str(q.get("enqueuedAt"), 40), "wait": wait_of(q, pipe, free[pool])})
    return {"slots": slots, "queue": queue, "pipeline": pipe,
            "counts": {p: {"cap": caps[p], "used": len(holders[p]), "free": free[p]} for p in caps}}


@router.get("/status")
def get_status() -> dict[str, Any]:
    """The engine's status as it is, plus `view`: every slot, the queue with wait reasons, the pipeline's stop."""
    ensure_health()
    s = status()
    if s.get("error"):
        return s
    try:
        view = slot_view(s)
    except Exception as e:  # noqa: BLE001 — the raw status still answers when an unexpected shape trips the view
        view = {"error": f"{type(e).__name__}: {e}"[:300]}
    return {**s, "view": view}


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
