"""Pipeline Autofixer, server routes (autofix@1). Mounted at /api/plugins/pipeline-autofixer/.

Brett, Nov 28 2026: "a headless session on the VPS that does everything needed to fix the pipeline with zero human
intervention, and a live UI screen to watch it."

  GET  status                      the current run and its totals (progressPct, pass / fail / running, costUsd, next)
  GET  activities?after=&state=    this run's activities, newest first, without details (after: ISO time or an id)
  GET  activities/{id}             one activity with all its details (commands, output, errors, files, PRs, CI runs)
  GET  task                        the task memory (doing, done, next, notes) and when it must be read again
  GET  missing                     what the session could not get by itself (token, key, tool)
  GET  terminal?after=<seq>        the session's input and output chunks {seq, stream, text, at}, oldest first
  GET  terminal/stream             server-sent events: `chunk` for every new chunk (id = seq; Last-Event-ID resumes)
  GET  events                      server-sent events: activity-opened / -updated / -closed, totals, run
  POST start                       start the session (deploy/pipeline-autofixer/run.sh, through its systemd unit)
  POST stop                        stop it; two-step: the first call answers confirmation_required with a token

Every read goes through the console's data layer (server/data_store.py, `ds.plugin("pipeline-autofixer")`, namespace
plugins/pipeline-autofixer), so the namespace's mode decides where the rows come from. Nothing here writes a record:
the session writes them with autofixer.mjs and transcript.mjs; these routes only read them and start or stop the unit.
The keys (framework/spec/DATA-INVENTORY.md, autofixer.mjs):

  runs.json                     { current, runs[] }                         autofix_runs
  task.json                     { doing[], done[], next[], notes, … }       autofix_task
  activities/<runId>/<id>.json  one activity                                autofix_activities
  terminal/<runId>/<seq>.json   one chunk { runId, seq, stream, text, at }  autofix_terminal
  missing/<id>.json             one missing thing                           autofix_missing

Start and stop run on the VPS host: directly when the console runs there (systemd present, or AXF_AUTOFIX_HOST=local),
else as one fixed command through the systems check's `vps_run` (a veto call on axHub). Stop records the run as stopped
first (autofixer.mjs run stop) so the watchdog does not relaunch it.

Systems check (axf.health@1): "Pipeline autofixer" is red when the run is dead (stopped without passing, or silent for
STUCK_MIN) while its latest probes fail, or when a missing thing is open; its auto fix restarts the session.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

import data_store as ds
import plugin_services

router = APIRouter()
FOLDER = "pipeline-autofixer"
NAMESPACE = "plugins/pipeline-autofixer"
RUNS_KEY = "runs.json"
TASK_KEY = "task.json"
UNIT = "axf-pipeline-autofixer.service"
SESSION = "axf-pipeline-autofixer"
HEALTH = "axf.health@1"
FIXER_SOURCE = "axf.fixer-source@1"
RUN_NAME = "pipeline-autofixer-run"
CHECK_ID = "pipeline-autofixer"

# autofix@1 (framework/core/pipeline-autofix.mjs): the same words and limits as the reference engine
RUN_STATES = ("starting", "running", "stuck", "restarting", "waiting-missing", "passed", "stopped")
LIVE_STATES = ("starting", "running", "stuck", "restarting", "waiting-missing")
ACTIVITY_STATES = ("running", "pass", "fail", "skipped")
ACTIVITY_KINDS = ("action", "check", "test", "fix", "ci", "merge", "restart")
STUCK_MIN = 10
REREAD_MIN = 20

PAGE_DEFAULT = 200
PAGE_MAX = 1000
TERMINAL_DEFAULT = 500
TERMINAL_MAX = 2000
STREAM_EVERY_S = 1.0
KEEPALIVE_S = 15.0
CONFIRM_TTL_S = 300.0
HOST_TIMEOUT_S = 60
_SLUG = re.compile(r"[^a-z0-9]+")


# ── time and small helpers ────────────────────────────────────────────────────────────────────────────────────────────

def now_iso() -> str:
    pinned = os.environ.get("AXF_AUTOFIX_NOW")
    if pinned and parse_ms(pinned) is not None:
        return pinned
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_ms(s: Any) -> float | None:
    """An ISO time → epoch milliseconds, None when it is not one."""
    if not isinstance(s, str) or not s:
        return None
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp() * 1000


def slug(s: Any) -> str:
    return _SLUG.sub("-", str(s or "").lower()).strip("-")[:80]


def usd(n: Any) -> float:
    try:
        v = float(n)
    except (TypeError, ValueError):
        return 0.0
    return round(v, 4) if math.isfinite(v) and v > 0 else 0.0


def _str(v: Any) -> str:
    return v if isinstance(v, str) else ""


def _int(v: Any, default: int = 0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


# ── records (the read side of autofix@1's norm* functions) ────────────────────────────────────────────────────────────

def norm_run(r: Any) -> dict[str, Any]:
    r = r if isinstance(r, dict) else {}
    state = r.get("state") if r.get("state") in RUN_STATES else ("starting" if r.get("id") else "stopped")
    out = {"id": _str(r.get("id")), "state": state, "startedAt": _str(r.get("startedAt")), "lastSeenAt": _str(r.get("lastSeenAt")),
           "session": _str(r.get("session")), "model": _str(r.get("model")), "costUsd": usd(r.get("costUsd")),
           "lastTaskReadAt": _str(r.get("lastTaskReadAt"))}
    for k in ("title", "endedAt", "tokens"):
        if r.get(k):
            out[k] = r[k]
    return out


def _texts(v: Any) -> list[str]:
    if isinstance(v, str):
        return [v] if v else []
    if not isinstance(v, list):
        return []
    return [t for t in ((x if isinstance(x, str) else (x.get("text") if isinstance(x, dict) else None)) for x in v) if isinstance(t, str) and t]


def norm_task(doc: Any) -> dict[str, Any]:
    """task.json rows → the contract's task memory (autofixer.mjs taskFromRows)."""
    d = doc if isinstance(doc, dict) else {}
    doing = (_texts(d.get("doing")) or [""])[0]
    done = _texts(d.get("done"))
    nxt = [x for x in _texts(d.get("next")) if x != doing and x not in done]
    notes = d.get("notes")
    if isinstance(notes, list):
        notes = "\n".join(_texts(notes))
    return {"doing": doing, "done": done, "next": nxt, "notes": notes if isinstance(notes, str) else "",
            "updatedAt": _str(d.get("updatedAt")), "rereadDueAt": _str(d.get("rereadDueAt"))}


def norm_details(d: Any) -> dict[str, Any]:
    d = d if isinstance(d, dict) else {}
    lst = lambda k: d.get(k) if isinstance(d.get(k), list) else []  # noqa: E731
    return {"commands": lst("commands"), "output": _str(d.get("output")), "errors": lst("errors"), "files": lst("files"),
            "prs": lst("prs"), "ciRuns": lst("ciRuns")}


def norm_activity(a: Any) -> dict[str, Any]:
    a = a if isinstance(a, dict) else {}
    state = a.get("state") if a.get("state") in ACTIVITY_STATES else "running"
    started, ended = _str(a.get("startedAt")), ("" if state == "running" else _str(a.get("endedAt")))
    s, e = parse_ms(started), parse_ms(ended)
    duration = max(0, int(e - s)) if s is not None and e is not None else (0 if state == "running" else max(0, _int(a.get("durationMs"))))
    return {"id": _str(a.get("id")), "runId": _str(a.get("runId")), "kind": a.get("kind") if a.get("kind") in ACTIVITY_KINDS else "action",
            "title": _str(a.get("title")), "state": state, "startedAt": started, "endedAt": ended, "durationMs": duration,
            "costUsd": usd(a.get("costUsd")), "details": norm_details(a.get("details"))}


def activity_summary(a: dict[str, Any], at: str) -> dict[str, Any]:
    """A row of the list: everything but the details, the live duration of a running row, and what the details hold."""
    d = a["details"]
    row = {k: v for k, v in a.items() if k != "details"}
    if a["state"] == "running":
        s, n = parse_ms(a["startedAt"]), parse_ms(at)
        row["durationMs"] = max(0, int(n - s)) if s is not None and n is not None else 0
    row["counts"] = {"commands": len(d["commands"]), "errors": len(d["errors"]), "files": len(d["files"]), "prs": len(d["prs"]), "ciRuns": len(d["ciRuns"]),
                     "output": len(d["output"])}
    return row


def norm_missing(m: Any) -> dict[str, Any]:
    """missing/<id>.json → the contract record: `notified` is the time Brett was told, '' until then."""
    m = m if isinstance(m, dict) else {}
    n = m.get("notified")
    notified = n if isinstance(n, str) else ((_str(m.get("notifiedAt")) or _str(m.get("at"))) if n is True else "")
    return {"id": _str(m.get("id")), "what": _str(m.get("what")), "kind": m.get("kind") if m.get("kind") in ("token", "key", "tool", "other") else "other",
            "why": _str(m.get("why")), "at": _str(m.get("at")), "notified": notified}


def norm_chunk(c: Any) -> dict[str, Any] | None:
    if not isinstance(c, dict) or _int(c.get("seq"), -1) < 0:
        return None
    return {"seq": _int(c.get("seq")), "stream": "in" if c.get("stream") == "in" else "out", "text": _str(c.get("text")), "at": _str(c.get("at"))}


# ── the rules the screen and the health check read (autofix@1 totals, isLive, isStale, rereadDue) ───────────────────

def is_live(run: dict[str, Any]) -> bool:
    return bool(run.get("id")) and run.get("state") in LIVE_STATES


def is_stale(run: dict[str, Any], at: str) -> bool:
    if not is_live(run) or run.get("state") in ("restarting", "waiting-missing"):
        return False
    seen, n = parse_ms(run.get("lastSeenAt") or run.get("startedAt")), parse_ms(at)
    return seen is not None and n is not None and n - seen >= STUCK_MIN * 60_000


def is_dead(run: dict[str, Any], at: str) -> bool:
    """Ended without passing, or live on paper but silent past STUCK_MIN."""
    if not run.get("id") or run.get("state") == "passed":
        return False
    return run.get("state") == "stopped" or is_stale(run, at)


def totals(run: dict[str, Any], activities: list[dict[str, Any]], task: dict[str, Any]) -> dict[str, Any]:
    mine = [a for a in activities if not a.get("runId") or a.get("runId") == run.get("id")]
    jobs = len(task["done"]) + (1 if task["doing"] else 0) + len(task["next"])
    if run.get("state") == "passed":
        pct = 100
    elif not jobs:
        pct = 0
    else:
        pct = min(99, (len(task["done"]) * 100) // jobs)
    return {"progressPct": pct, "pass": sum(1 for a in mine if a["state"] == "pass"), "fail": sum(1 for a in mine if a["state"] == "fail"),
            "running": sum(1 for a in mine if a["state"] == "running"), "costUsd": usd(max(run.get("costUsd") or 0, sum(a["costUsd"] for a in mine))),
            "next": task["next"][0] if task["next"] else ""}


def reread(task: dict[str, Any], run: dict[str, Any], at: str) -> dict[str, Any]:
    due_ms, n = parse_ms(task.get("rereadDueAt")), parse_ms(at)
    stuck = run.get("state") == "stuck"
    due = stuck or due_ms is None or n is None or n >= due_ms
    in_min = 0 if due else max(0, math.ceil((due_ms - n) / 60_000))
    return {"due": due, "inMin": in_min, "rereadDueAt": task.get("rereadDueAt", ""), "lastTaskReadAt": run.get("lastTaskReadAt", ""), "everyMin": REREAD_MIN}


def failing_probes(activities: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The checks whose latest result failed (one per title: a check that passed again since is not failing)."""
    latest: dict[str, dict[str, Any]] = {}
    for a in sorted((a for a in activities if a["kind"] == "check" and a["state"] in ("pass", "fail")), key=lambda a: (a["startedAt"], a["id"])):
        latest[a["title"] or a["id"]] = a
    return [a for a in latest.values() if a["state"] == "fail"]


# ── the store: reads through data_store only ──────────────────────────────────────────────────────────────────────────

class Store:
    """The plugin's records through the console's data layer (ds.plugin): read-only."""

    def __init__(self) -> None:
        self._chunks: dict[tuple[str, int], dict[str, Any]] = {}  # terminal rows never change once written

    @property
    def d(self) -> ds.PluginData:
        return ds.plugin(FOLDER)

    def _list(self, rel: str) -> list[str]:
        try:
            return ds.list_files(self.d.path(rel))
        except ds.DataStoreError:
            return []

    def _read(self, rel: str, default: Any = None) -> Any:
        try:
            return self.d.read_json(rel, default)
        except (ds.DataStoreError, ValueError, OSError):
            return default

    def runs(self) -> dict[str, Any]:
        doc = self._read(RUNS_KEY, None)
        if not isinstance(doc, dict) or not isinstance(doc.get("runs"), list):
            return {"current": "", "runs": []}
        return {"current": _str(doc.get("current")), "runs": [r for r in doc["runs"] if isinstance(r, dict) and r.get("id")]}

    def run(self, run_id: str = "") -> dict[str, Any]:
        doc = self.runs()
        want = run_id or doc["current"]
        row = next((r for r in doc["runs"] if r.get("id") == want), None)
        if row is None and not run_id and doc["runs"]:
            row = doc["runs"][0]
        return norm_run(row)

    def task(self) -> dict[str, Any]:
        return norm_task(self._read(TASK_KEY, None))

    def activities(self, run_id: str) -> list[dict[str, Any]]:
        if not run_id:
            return []
        base = f"activities/{slug(run_id) or 'run'}"
        rows = [norm_activity(self._read(f"{base}/{n}", None)) for n in self._list(base) if n.endswith(".json") and "/" not in n]
        rows = [a for a in rows if a["id"]]
        rows.sort(key=lambda a: (a["startedAt"], a["id"]), reverse=True)
        return rows

    def activity(self, activity_id: str, run_id: str = "") -> dict[str, Any] | None:
        name = f"{slug(activity_id)}.json"
        rid = run_id or self.run()["id"]
        if rid:
            a = self._read(f"activities/{slug(rid) or 'run'}/{name}", None)
            if isinstance(a, dict):
                return norm_activity(a)
        if run_id:
            return None
        for rel in self._list("activities"):  # an older run's row
            if rel.endswith("/" + name):
                a = self._read(f"activities/{rel}", None)
                if isinstance(a, dict):
                    return norm_activity(a)
        return None

    def missing(self) -> list[dict[str, Any]]:
        rows = [norm_missing(self._read(f"missing/{n}", None)) for n in self._list("missing") if n.endswith(".json") and "/" not in n]
        rows = [m for m in rows if m["id"]]
        rows.sort(key=lambda m: m["at"])
        return rows

    def seqs(self, run_id: str) -> list[int]:
        if not run_id:
            return []
        out = []
        for n in self._list(f"terminal/{slug(run_id) or 'run'}"):
            stem = n[:-5] if n.endswith(".json") and "/" not in n else ""
            if stem.isdigit():
                out.append(int(stem))
        return sorted(out)

    def chunks(self, run_id: str, after: int = 0, limit: int = TERMINAL_DEFAULT) -> tuple[list[dict[str, Any]], int]:
        """Chunks with seq > after, oldest first, at most `limit`; and the newest seq stored."""
        seqs = self.seqs(run_id)
        last = seqs[-1] if seqs else 0
        want = [s for s in seqs if s > after][:limit]
        out = []
        for s in want:
            key = (run_id, s)
            c = self._chunks.get(key)
            if c is None:
                c = norm_chunk(self._read(f"terminal/{slug(run_id) or 'run'}/{s:06d}.json", None))
                if c is None:
                    continue
                if len(self._chunks) > 20_000:
                    self._chunks.clear()
                self._chunks[key] = c
            out.append(c)
        return out, last

    def snapshot(self, at: str | None = None) -> dict[str, Any]:
        at = at or now_iso()
        run = self.run()
        task = self.task()
        acts = self.activities(run["id"])
        missing = self.missing()
        return {"at": at, "run": run, "task": task, "activities": acts, "missing": missing, "totals": totals(run, acts, task)}


STORE = Store()


# ── the host: start, stop, restart ────────────────────────────────────────────────────────────────────────────────────

def host_root() -> str:
    return os.environ.get("AXF_AUTOFIX_HOST_ROOT") or "/opt/axf"


def _launch(verb: str) -> str:
    root = host_root()
    unit_or_script = (f"if systemctl cat {UNIT} >/dev/null 2>&1; then systemctl {verb} {UNIT}; "
                      f"else {'tmux kill-session -t ' + SESSION + ' 2>/dev/null; ' if verb == 'restart' else ''}"
                      f"setsid -f bash deploy/pipeline-autofixer/run.sh </dev/null >/dev/null 2>&1; fi")
    return f"cd {root} && {unit_or_script} && echo {verb}ed"


def start_command() -> str:
    return _launch("start")


def restart_command() -> str:
    return _launch("restart")


def stop_command() -> str:
    root = host_root()
    return (f"cd {root} && (node apps/console-web/plugins/{FOLDER}/autofixer.mjs run stop >/dev/null 2>&1 || true); "
            f"(systemctl stop {UNIT} 2>/dev/null || true); (tmux kill-session -t {SESSION} 2>/dev/null || true); echo stopped")


def _host_mode() -> str:
    m = os.environ.get("AXF_AUTOFIX_HOST", "").strip().lower()
    if m in ("local", "vps", "off"):
        return m
    return "local" if shutil.which("systemctl") and Path("/run/systemd/system").is_dir() else "vps"


def _run_local(command: str) -> dict[str, Any]:
    try:
        p = subprocess.run(["bash", "-c", command], capture_output=True, text=True, timeout=HOST_TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"state": "failed", "message": f"could not run on the host: {str(e)[:200]}"}
    if p.returncode == 0:
        return {"state": "done", "message": (p.stdout.strip().splitlines() or ["done"])[-1][:200]}
    return {"state": "failed", "message": ((p.stderr or p.stdout).strip()[-300:] or f"exit {p.returncode}")}


# Tests (and a console that wants its own route) replace this: command → {state: done | started | failed, message}.
host_runner: Callable[[str], dict[str, Any]] | None = None


def run_on_host(command: str) -> dict[str, Any]:
    if host_runner is not None:
        return host_runner(command)
    mode = _host_mode()
    if mode == "off":
        return {"state": "failed", "message": "host commands are switched off here (AXF_AUTOFIX_HOST=off)"}
    if mode == "local":
        return _run_local(command)
    reg = plugin_services.get(HEALTH)
    vps_run = getattr(reg, "vps_run", None) if reg is not None else None
    if not callable(vps_run):
        return {"state": "failed", "message": "the VPS host is not reachable from here: the systems check (vps_run) is off or missing"}
    try:
        r = vps_run(command)
    except Exception as e:  # noqa: BLE001 — the answer says what failed
        return {"state": "failed", "message": f"the VPS call failed: {str(e)[:200]}"}
    return r if isinstance(r, dict) else {"state": "failed", "message": "the VPS call answered nothing"}


_confirms: dict[str, float] = {}
_confirm_lock = threading.Lock()


def confirm_token() -> str:
    t = secrets.token_urlsafe(12)
    with _confirm_lock:
        n = time.time()
        for k in [k for k, exp in _confirms.items() if exp < n]:
            _confirms.pop(k, None)
        _confirms[t] = n + CONFIRM_TTL_S
    return t


def confirm_ok(token: str) -> bool:
    if not token:
        return False
    with _confirm_lock:
        exp = _confirms.pop(token, None)
    return exp is not None and exp >= time.time()


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if not raw:
        return {}
    try:
        b = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "the body is not JSON") from None
    return b if isinstance(b, dict) else {}


def _host_answer(r: dict[str, Any], **extra: Any) -> JSONResponse:
    ok = r.get("state") in ("done", "started")
    return JSONResponse({"ok": ok, **r, **extra}, status_code=200 if ok else 502)


# ── health@1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def health_probe() -> dict[str, Any]:
    snap = STORE.snapshot()
    run, missing, at = snap["run"], snap["missing"], snap["at"]
    t = snap["totals"]
    if missing:
        names = ", ".join(f"{m['what']} ({m['kind']})" for m in missing[:3]) + (f" and {len(missing) - 3} more" if len(missing) > 3 else "")
        return {"status": "error", "summary": f"The Pipeline Autofixer needs something it can't get itself: {names}.",
                "details": [f"{m['what']} ({m['kind']}): {m['why']}" for m in missing[:10]]}
    if not run["id"]:
        return {"status": "ok", "summary": "The Pipeline Autofixer has not run yet."}
    if run["state"] == "passed":
        return {"status": "ok", "summary": f"The Pipeline Autofixer passed the full pipeline test (run {run['id']}, ${t['costUsd']:.2f})."}
    failing = failing_probes(snap["activities"])
    if is_dead(run, at):
        why = "stopped" if run["state"] == "stopped" else f"silent since {run['lastSeenAt'] or run['startedAt']}"
        if failing:
            return {"status": "error", "summary": f"The Pipeline Autofixer is dead ({why}) while {len(failing)} pipeline probe{'s' if len(failing) != 1 else ''} fail.",
                    "details": [f"{a['title'] or a['id']}: failed {a['endedAt'] or a['startedAt']}" for a in failing[:10]]}
        return {"status": "warn", "summary": f"The Pipeline Autofixer is not running ({why}); its last probes passed."}
    return {"status": "ok", "summary": f"The Pipeline Autofixer is {run['state']}: {t['progressPct']}%, {t['pass']} pass, {t['fail']} fail, "
                                       f"{t['running']} running, ${t['costUsd']:.2f}{', next: ' + t['next'] if t['next'] else ''}."}


def health_autofix() -> dict[str, Any]:
    snap = STORE.snapshot()
    if snap["run"]["state"] == "passed":
        return {"state": "done", "message": "Nothing to restart: the full pipeline test passed."}
    if snap["missing"] and not is_dead(snap["run"], snap["at"]):
        return {"state": "failed", "message": "It is running; it waits on something only Brett can supply: " + ", ".join(m["what"] for m in snap["missing"][:3])}
    return run_on_host(restart_command())


# ── Fixer Watch: where this fixer is (capability axf.fixer-source@1) ──────────────────────────────────────────────────

def checkout_root() -> Path:
    """The checkout the session writes its logs in, as this process sees it (the console container mounts it)."""
    return Path(os.environ.get("AXF_AUTOFIX_LOG_ROOT") or Path(__file__).resolve().parents[5])


class FixerSource:
    """The Pipeline Autofixer as the fixer Fixer Watch follows: the session's stream-json output log and the plan log
    fix-cycle.mjs writes every merge, retry and undo to (fixer-run@1 plan log). The kill switch is this plugin's stop."""

    def source(self) -> dict[str, Any]:
        run = STORE.run()
        name = os.environ.get("AXF_AUTOFIX_NAME") or RUN_NAME
        root = checkout_root()
        return {"run": run["id"], "title": "Pipeline Autofixer", "model": run["model"],
                "output": str(root / f".axf-{name}.jsonl"), "plan": str(root / f".axf-{name}.plan.jsonl"),
                "unit": UNIT, "session": SESSION}

    def stop(self, reason: str = "") -> dict[str, Any]:
        r = run_on_host(stop_command())
        ok = r.get("state") in ("done", "started")
        return {"ok": ok, "message": _str(r.get("message")) or ("stopped" if ok else "the stop did not go through")}


def provide_fixer_source() -> None:
    plugin_services.provide(FIXER_SOURCE, FixerSource(), FOLDER)


_health_done = False


def ensure_health() -> bool:
    """Registers the check once the systems check provides axf.health@1 (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    reg = plugin_services.get(HEALTH)
    if reg is None:
        return False
    try:
        reg.register({"id": CHECK_ID, "label": "Pipeline autofixer", "service": "vps", "order": 64, "interval": 5 * 60,
                      "run": health_probe,
                      "breaks": "Nothing fixes the build pipeline by itself: failing probes stay failing until someone looks.",
                      "instructions": ["Builds → Pipeline Autofixer shows the run, its activities and what is missing.",
                                       "Something missing (a token, a key, a tool): supply it, then the session picks it up on its next pass.",
                                       f"Dead: POST /api/plugins/{FOLDER}/start, or on the VPS: systemctl restart {UNIT} (Auto fix does it)."],
                      "autoFix": {"label": "Restart the autofixer", "run": health_autofix}}, FOLDER)
    except Exception:  # noqa: BLE001 — the screen works without its check
        return False
    _health_done = True
    return True


def register_later(tries: int = 12) -> None:
    if not ensure_health() and tries > 1:
        t = threading.Timer(5.0, register_later, args=(tries - 1,))
        t.daemon = True
        t.start()


# ── server-sent events ────────────────────────────────────────────────────────────────────────────────────────────────

def sse(event: str, data: Any, eid: Any = None) -> str:
    return (f"id: {eid}\n" if eid is not None else "") + f"event: {event}\ndata: {json.dumps(data, default=str, separators=(',', ':'))}\n\n"


def _sig(a: dict[str, Any]) -> str:
    return json.dumps(a, sort_keys=True, default=str)


def event_frames(prev: dict[str, Any] | None, snap: dict[str, Any]) -> tuple[list[str], dict[str, Any]]:
    """What changed between two snapshots, as SSE frames; and the memory for the next call.
    run (its state or id moved), activity-opened / -updated / -closed (one per row), totals (any figure moved)."""
    at = snap["at"]
    run = snap["run"]
    mem = {"runId": run.get("id", ""), "run": _sig({k: run.get(k) for k in ("id", "state")}), "totals": _sig(snap["totals"]),
           "acts": {a["id"]: (a["state"], _sig(a)) for a in snap["activities"]}}
    frames: list[str] = []
    run_frame = {"run": run, "live": is_live(run), "stale": is_stale(run, at), "dead": is_dead(run, at), "missing": len(snap["missing"])}
    if prev is None:
        frames.append(sse("run", run_frame))
        frames.append(sse("totals", snap["totals"]))
        return frames, mem
    if prev["run"] != mem["run"]:
        frames.append(sse("run", run_frame))
    old = prev["acts"] if prev["runId"] == mem["runId"] else {}
    for a in sorted(snap["activities"], key=lambda a: (a["startedAt"], a["id"])):
        was = old.get(a["id"])
        if was is not None and was[1] == mem["acts"][a["id"]][1]:
            continue
        row = activity_summary(a, at)
        if was is None:
            frames.append(sse("activity-opened", row))
            if a["state"] != "running":
                frames.append(sse("activity-closed", row))
        elif was[0] == "running" and a["state"] != "running":
            frames.append(sse("activity-closed", row))
        else:
            frames.append(sse("activity-updated", row))
    if prev["totals"] != mem["totals"]:
        frames.append(sse("totals", snap["totals"]))
    return frames, mem


def _stream(gen: Any) -> StreamingResponse:
    return StreamingResponse(gen, media_type="text/event-stream", headers={"cache-control": "no-store", "x-accel-buffering": "no"})


# ── routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/status")
def get_status() -> dict[str, Any]:
    """The Pipeline Autofixer's current run and its totals: progressPct, pass / fail / running counts, costUsd, what is next, and whether it is live, stuck or dead."""
    snap = STORE.snapshot()
    run, at = snap["run"], snap["at"]
    runs = STORE.runs()["runs"]
    return {"$axf": "autofix-status@1", "at": at, "run": run, "totals": snap["totals"], "doing": snap["task"]["doing"],
            "live": is_live(run), "stale": is_stale(run, at), "dead": is_dead(run, at),
            "missing": len(snap["missing"]), "failingProbes": len(failing_probes(snap["activities"])),
            "reread": reread(snap["task"], run, at),
            "runs": [{k: r.get(k) for k in ("id", "state", "startedAt", "endedAt", "costUsd")} for r in runs[:10]]}


@router.get("/activities")
def get_activities(after: str = "", state: str = "", run: str = "", limit: int = PAGE_DEFAULT) -> dict[str, Any]:
    """Every action, check and test of the run (default: the current one), newest first, without details; state filters by badge (running, pass, fail, skipped; comma list), after (an ISO time or an activity id) keeps only the rows started or changed since."""
    at = now_iso()
    rid = run or STORE.run()["id"]
    rows = STORE.activities(rid)
    want = {s.strip() for s in state.split(",") if s.strip()}
    bad = want - set(ACTIVITY_STATES)
    if bad:
        raise HTTPException(400, f"state: one of {', '.join(ACTIVITY_STATES)} (not {', '.join(sorted(bad))})")
    if want:
        rows = [a for a in rows if a["state"] in want]
    if after:
        t = parse_ms(after)
        if t is not None:
            rows = [a for a in rows if (parse_ms(a["startedAt"]) or 0) > t or (parse_ms(a["endedAt"]) or 0) > t or a["state"] == "running"]
        else:
            ids = [a["id"] for a in STORE.activities(rid)]
            if after in ids:
                newer = set(ids[: ids.index(after)])
                rows = [a for a in rows if a["id"] in newer]
    total = len(rows)
    rows = rows[: max(1, min(PAGE_MAX, limit))]
    stamps = [x for a in rows for x in (a["startedAt"], a["endedAt"]) if x]
    return {"at": at, "runId": rid, "total": total, "items": [activity_summary(a, at) for a in rows],
            "cursor": max(stamps, key=lambda s: parse_ms(s) or 0) if stamps else after}


@router.get("/activities/{activity_id}")
def get_activity(activity_id: str, run: str = "") -> dict[str, Any]:
    """One activity with all its details: the commands it ran, output, errors, files, PRs and CI runs."""
    a = STORE.activity(activity_id, run)
    if a is None:
        raise HTTPException(404, f"no activity {activity_id}")
    row = activity_summary(a, now_iso())
    return {**row, "details": a["details"]}


@router.get("/task")
def get_task() -> dict[str, Any]:
    """The session's task memory: what it is doing, has done and does next, its notes, and when it must re-read it (every 20 minutes, or at once when stuck)."""
    at = now_iso()
    task, run = STORE.task(), STORE.run()
    return {"$axf": "autofix-task@1", "at": at, **task, "reread": reread(task, run, at)}


@router.get("/missing")
def get_missing() -> dict[str, Any]:
    """What the session could not get by itself (a token, a key, a third-party tool): what, why, when it was logged and when Brett was told."""
    items = STORE.missing()
    return {"at": now_iso(), "items": items, "open": len(items), "toNotify": sum(1 for m in items if not m["notified"])}


@router.get("/terminal")
def get_terminal(after: int = 0, run: str = "", limit: int = TERMINAL_DEFAULT) -> dict[str, Any]:
    """The headless session's input and output as chunks {seq, stream (in or out), text, at}, oldest first, after a seq."""
    rid = run or STORE.run()["id"]
    items, last = STORE.chunks(rid, max(0, after), max(1, min(TERMINAL_MAX, limit)))
    return {"runId": rid, "items": items, "last": last, "next": items[-1]["seq"] if items else max(0, after), "more": bool(items) and items[-1]["seq"] < last}


@router.get("/terminal/stream")
async def terminal_stream(request: Request, after: int = 0, run: str = "", once: bool = False) -> StreamingResponse:
    """Server-sent events of the session's terminal: `chunk` {seq, stream, text, at} for every new chunk (id = seq, Last-Event-ID resumes), `run` when a new run starts."""
    resume = request.headers.get("last-event-id", "")
    start = _int(resume, after) if resume.isdigit() else max(0, after)

    async def gen():
        yield "retry: 2000\n\n"
        rid = run or (await asyncio.to_thread(STORE.run))["id"]
        seq = start
        yield sse("run", {"runId": rid, "after": seq})
        idle = 0.0
        while True:
            if not run:
                cur = (await asyncio.to_thread(STORE.run))["id"]
                if cur != rid:
                    rid, seq = cur, 0
                    yield sse("run", {"runId": rid, "after": 0})
            items, _ = await asyncio.to_thread(STORE.chunks, rid, seq, TERMINAL_MAX)
            for c in items:
                seq = c["seq"]
                yield sse("chunk", c, seq)
            if items:
                idle = 0.0
            if once:
                return
            if await request.is_disconnected():
                return
            idle += STREAM_EVERY_S
            if idle >= KEEPALIVE_S:
                idle = 0.0
                yield ": keepalive\n\n"
            await asyncio.sleep(STREAM_EVERY_S)

    return _stream(gen())


@router.get("/events")
async def events(request: Request, once: bool = False) -> StreamingResponse:
    """Server-sent events of the run: `run` (state moved), `activity-opened`, `activity-updated`, `activity-closed` (one row each, details on GET activities/{id}) and `totals`."""
    async def gen():
        yield "retry: 2000\n\n"
        mem = None
        idle = 0.0
        while True:
            snap = await asyncio.to_thread(STORE.snapshot)
            frames, mem = event_frames(mem, snap)
            for f in frames:
                yield f
            if frames:
                idle = 0.0
            if once:
                return
            if await request.is_disconnected():
                return
            idle += STREAM_EVERY_S
            if idle >= KEEPALIVE_S:
                idle = 0.0
                yield ": keepalive\n\n"
            await asyncio.sleep(STREAM_EVERY_S)

    return _stream(gen())


@router.post("/start")
async def start(request: Request) -> JSONResponse:
    """Start the Pipeline Autofixer's headless session on the VPS (deploy/pipeline-autofixer/run.sh through its systemd unit); a second instance is refused by run.sh, a live run is left alone."""
    run = STORE.run()
    if is_live(run) and not is_stale(run, now_iso()):
        return JSONResponse({"ok": True, "state": "done", "message": f"Already {run['state']}: run {run['id']}.", "run": run})
    r = await asyncio.to_thread(run_on_host, start_command())
    return _host_answer(r, run=run)


@router.post("/stop")
async def stop(request: Request, token: str = "") -> JSONResponse:
    """Stop the Pipeline Autofixer: records the run as stopped, then stops its unit and session. Two-step: the first call answers confirmation_required with a token; send it back as confirm (body) or token (query)."""
    b = await _body(request)
    token = _str(b.get("confirm")) or _str(b.get("confirmToken")) or token or request.query_params.get("confirm", "")
    run = STORE.run()
    if not confirm_ok(token):
        return JSONResponse({"ok": False, "code": "confirmation_required", "confirm": confirm_token(), "ttlMs": int(CONFIRM_TTL_S * 1000),
                             "message": f"Stopping ends run {run['id'] or '(none)'} ({run['state']}) and its session. Send the same call again with this confirm token.",
                             "run": run})
    r = await asyncio.to_thread(run_on_host, stop_command())
    return _host_answer(r, run=run)
