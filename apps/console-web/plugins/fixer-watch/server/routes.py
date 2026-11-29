"""Fixer watch, server routes (fixer-run@1, framework/spec/FIXER-RUN.md). Mounted at /api/plugins/fixer-watch/.

Brett, Nov 29 2026: "a console page to watch the autonomous VPS fixer live, no refresh."

  GET  runs                      every run, newest first: header, totals, badge counts; `current` is the one to open
  GET  run/{id}/state            the run folded into one fixer-run@1 document (the reducer port, fold.py)
  GET  run/{id}/stream           server-sent events, one per fixer event (event = kind, id = seq). Resumes from
                                 Last-Event-ID or ?since=; a first load, or a cursor outside the replay window, gets
                                 one `snapshot` first. `: ping` every 15 seconds. Closes after the run's `ended` event
  GET  run/{id}/events?since=    the events after a seq, oldest first, paged (older terminal output by seq range)
  GET  health                    one sample of the host now: CPU load, memory, disk free (/proc and statvfs)
  POST health/interval           how often the sample goes into the stream, 1 to 5 seconds
  POST kill                      the kill switch: needs { confirm: true, reason }. Stops the fixer process, records the
                                 kill on the stream and raises the alert (axf.notify@1, type fixer-watch.kill)
  GET  source                    which fixer is being watched and whether its logs are there

Systems check (axf.health@1): "Fixer Watch" warns while no fixer is being followed (no source set up, or its output
log is not there), with the steps to set one up; it is fine once a run is on the page.

`{id}` may be `current`: the live run, else the newest. Every row is read through the console's data layer
(data_store, namespace plugins/fixer-watch, table fixer_run_events); only ingest.py writes, through its one Writer
per run. A run's folded state and its replay window are kept in memory and fed by the writer as it stores each event,
and by a read of the store for events another process wrote.
"""
from __future__ import annotations

import asyncio
import copy
import json
import os
import threading
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

import plugin_services

from . import fold, health, ingest

router = APIRouter()
FOLDER = ingest.FOLDER
NOTIFY = "axf.notify@1"
HEALTH = "axf.health@1"
CHECK_ID = "fixer-watch"
ALERT_SOURCE = "fixer-watch"
ALERT_LINK = "#/fixer-watch"
TYPE_KILL = "fixer-watch.kill"
TYPE_FAILED = "fixer-watch.run-failed"

REPLAY = 3000          # events kept for resume (the contract: at least the newest 2000)
PAGE_DEFAULT = 500
PAGE_MAX = 2000
STREAM_EVERY_S = 0.25
STORE_EVERY_S = 2.0
PING_S = 15.0
REASON_MIN = 3


class Run:
    """One run in memory: the folded document and the newest events, in seq order."""

    def __init__(self, run_id: str):
        self.id = run_id
        self.lock = threading.RLock()
        self.fold = fold.Fold(run_id)
        self.events: list[dict[str, Any]] = []
        self.read_at = 0.0

    @property
    def state(self) -> dict[str, Any]:
        return self.fold.state

    def add(self, ev: dict[str, Any]) -> bool:
        with self.lock:
            if self.fold.apply(ev) not in ("applied", "unknown"):
                return False
            self.events.append(ev)
            del self.events[:-REPLAY]
            return True

    def refresh(self, force: bool = False) -> None:
        """Fold in what the store holds past the cursor (events written by another process, or before this one started)."""
        with self.lock:
            if not force and time.monotonic() - self.read_at < STORE_EVERY_S:
                return
            self.read_at = time.monotonic()
            for seq in ingest.STORE.seqs(self.id):
                if seq <= self.state["seq"]:
                    continue
                ev = ingest.STORE.event(self.id, seq)
                if ev is None or not self.add(ev):
                    break  # a gap: the row is not there yet

    def after(self, cursor: int, limit: int = PAGE_MAX) -> list[dict[str, Any]]:
        with self.lock:
            if not self.events or cursor >= self.state["seq"]:
                return []
            first = self.events[0]["seq"]
            if cursor + 1 < first:
                return []
            return self.events[cursor + 1 - first: cursor + 1 - first + limit]

    def can_resume(self, cursor: int) -> bool:
        with self.lock:
            if cursor == self.state["seq"]:
                return True
            return bool(self.events) and self.events[0]["seq"] <= cursor + 1 <= self.state["seq"]

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            state = copy.deepcopy(self.state)
        return {"v": 1, "run": self.id, "seq": state["seq"], "at": ingest.now_iso(), "kind": "snapshot", "state": state}


_runs: dict[str, Run] = {}
_runs_lock = threading.Lock()


def run_of(run_id: str, create: bool = False) -> Run | None:
    with _runs_lock:
        r = _runs.get(run_id)
        if r is None and (create or run_id in ingest.STORE.runs()):
            r = _runs[run_id] = Run(run_id)
    if r is not None:
        r.refresh()
    return r


def forget_runs() -> None:
    with _runs_lock:
        _runs.clear()


def _fed(ev: dict[str, Any]) -> None:
    """The writer stored an event: fold it in now, and raise the run-failed alert when the run ends that way."""
    r = run_of(ev["run"], create=True)
    if r is not None:
        r.add(ev)
    if ev.get("kind") == "run" and ev.get("state") == "ended" and ev.get("outcome") == "failed":
        alert(TYPE_FAILED, f"fixer-watch:run-failed:{ev['run']}", "error", "The autonomous fixer stopped without finishing",
              ev.get("why") or "The run ended as failed.", ev["run"])


ingest.on_event(_fed)


def alert(type_id: str, key: str, severity: str, title: str, body: str, run_id: str) -> bool:
    """Into the console's alert hub, which asks axf.notify@1 where it may go. False when it was not raised."""
    gate = plugin_services.get(NOTIFY)
    try:
        if gate is not None and callable(getattr(gate, "allowed", None)) and not gate.allowed(type_id, "banner") and not gate.allowed(type_id, "amberx"):
            return False
        import console_context as cx
        cx.raise_alert({"source": ALERT_SOURCE, "key": key, "severity": severity, "title": title[:160], "body": body[:600], "link": ALERT_LINK,
                        "meta": {"type": type_id, "kind": type_id, "run": run_id}})
        return True
    except Exception:  # noqa: BLE001 — an alert that can't be raised never fails the call
        return False


def all_runs() -> list[Run]:
    out = []
    for rid in ingest.STORE.runs():
        r = run_of(rid)
        if r is not None:
            out.append(r)
    out.sort(key=lambda r: (r.state["run"]["startedAt"] or (r.events[0]["at"] if r.events else ""), r.id), reverse=True)
    return out


def current_id(runs: list[Run] | None = None) -> str:
    runs = all_runs() if runs is None else runs
    live = next((r for r in runs if r.state["run"]["state"] != "ended"), None)
    return (live or (runs[0] if runs else None)).id if runs else ""


def need_run(run_id: str) -> Run:
    rid = current_id() if run_id == "current" else run_id
    r = run_of(rid) if fold.is_id(rid) else None
    if r is None:
        raise HTTPException(404, "no fixer run yet" if run_id == "current" else f"no fixer run {run_id}")
    return r


def sse(ev: dict[str, Any]) -> str:
    return f"id: {ev['seq']}\nevent: {ev['kind']}\ndata: {json.dumps(ev, default=str, separators=(',', ':'))}\n\n"


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if not raw:
        return {}
    try:
        b = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "the body is not JSON") from None
    return b if isinstance(b, dict) else {}


# ── health@1: is the page following a fixer? ─────────────────────────────────────────────────────────────────────────

def health_probe() -> dict[str, Any]:
    src = ingest.INGEST.source()
    runs = all_runs()
    live = next((r for r in runs if r.state["run"]["state"] != "ended"), None)
    if live is not None:
        t = fold.summary(live.state)
        return {"status": "ok", "summary": f"Fixer Watch is following run {t['id']} ({t['state']}, ${t['usd']:.2f})."}
    if not (src.get("output") or src.get("plan")):
        return {"status": "warn", "summary": "Fixer Watch is not following a fixer: no source is set up, so the page shows no run.",
                "details": ["Set AXF_FIXER_WATCH_OUTPUT to the fixer session's stream-json log (and AXF_FIXER_WATCH_PLAN to its plan log, if it writes one).",
                            f"Or have the plugin that runs the fixer provide capability {ingest.SOURCE}."]}
    missing = [k for k in ("output", "plan") if src.get(k) and not os.path.exists(src[k])]
    if missing and not runs:
        return {"status": "warn", "summary": "Fixer Watch has a source but its log is not there yet: " + ", ".join(src[k] for k in missing) + "."}
    if not runs:
        return {"status": "ok", "summary": "Fixer Watch is set up; the fixer has not run yet."}
    t = fold.summary(runs[0].state)
    return {"status": "ok", "summary": f"Fixer Watch: the last run {t['id']} ended ({t['outcome'] or 'stopped'}, ${t['usd']:.2f})."}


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
        reg.register({"id": CHECK_ID, "label": "Fixer Watch", "service": "vps", "order": 65, "interval": 5 * 60, "run": health_probe,
                      "breaks": "Builds → Fixer Watch shows no run: the autonomous fixer cannot be watched or stopped from the console.",
                      "instructions": ["On the VPS, in the console's environment (/opt/axf/.axf-console/env): AXF_FIXER_WATCH_OUTPUT=<the fixer session's stream-json log>.",
                                       "For the kill switch, one of: AXF_FIXER_WATCH_UNIT=<its systemd unit>, AXF_FIXER_WATCH_SESSION=<its tmux session>, AXF_FIXER_WATCH_STOP=<one fixed command>.",
                                       "Optional: AXF_FIXER_WATCH_PLAN, AXF_FIXER_WATCH_TITLE, AXF_FIXER_WATCH_CAP_MIN, AXF_FIXER_WATCH_CAP_USD. Then restart the console.",
                                       f"GET /api/plugins/{FOLDER}/source shows what is being followed."]}, FOLDER)
    except Exception:  # noqa: BLE001 — the page works without its check
        return False
    _health_done = True
    return True


def register_later(tries: int = 12) -> None:
    if not ensure_health() and tries > 1:
        t = threading.Timer(5.0, register_later, args=(tries - 1,))
        t.daemon = True
        t.start()


# ── routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/runs")
def get_runs() -> dict[str, Any]:
    """Every run of the autonomous fixer, newest first: state, outcome, title, when, cost in dollars and tokens, how many plans and how many actions passed, failed, are running or were skipped. `current` is the run the watch page opens."""
    runs = all_runs()
    return {"at": ingest.now_iso(), "current": current_id(runs), "runs": [fold.summary(r.state) for r in runs]}


@router.get("/run/{run_id}/state")
def get_state(run_id: str) -> dict[str, Any]:
    """One fixer run folded into a single fixer-run@1 document: the header, the plan tree (plans, decisions, actions with their badges, times, details and cost), the total cost, the timer, the newest health sample, the kill switch and the tails of the terminal and the plain-English feed. `current` picks the live run."""
    r = need_run(run_id)
    r.refresh(force=True)
    with r.lock:
        return copy.deepcopy(r.state)


@router.get("/run/{run_id}/events")
def get_events(run_id: str, since: int = 0, limit: int = PAGE_DEFAULT, kinds: str = "") -> dict[str, Any]:
    """A fixer run's events after seq `since`, oldest first (at most `limit`); `kinds` keeps only some (comma list, e.g. output or say,plan). `next` is the cursor for the following page, `more` says whether there is one."""
    r = need_run(run_id)
    r.refresh(force=True)
    since, limit = max(0, since), max(1, min(PAGE_MAX, limit))
    want = {k.strip() for k in kinds.split(",") if k.strip()}
    last = r.state["seq"]
    items: list[dict[str, Any]] = []
    cursor = since
    while cursor < last and len(items) < limit:
        batch = r.after(cursor, limit)
        if not batch:  # older than the replay window: read the rows
            ev = ingest.STORE.event(r.id, cursor + 1)
            batch = [ev] if ev is not None else []
            if not batch:
                cursor += 1
                continue
        for ev in batch:
            cursor = ev["seq"]
            if not want or ev.get("kind") in want:
                items.append(ev)
                if len(items) >= limit:
                    break
    return {"run": r.id, "items": items, "next": cursor, "last": last, "more": cursor < last}


@router.get("/run/{run_id}/stream")
async def stream(request: Request, run_id: str, since: int = -1, once: bool = False) -> StreamingResponse:
    """Server-sent events of one fixer run: one event per fixer event (event = its kind, id = its seq). Resumes after Last-Event-ID or ?since=; otherwise sends one snapshot first. A ping comment every 15 seconds; closes after the run's ended event."""
    r = need_run(run_id)
    resume = request.headers.get("last-event-id", "")
    cursor = int(resume) if resume.isdigit() else since

    async def gen():
        nonlocal cursor
        yield "retry: 1000\n\n"
        await asyncio.to_thread(r.refresh, True)
        if cursor < 0 or not r.can_resume(cursor):
            snap = r.snapshot()
            cursor = snap["seq"]
            yield sse(snap)
        idle = 0.0
        while True:
            batch = r.after(cursor)
            for ev in batch:
                cursor = ev["seq"]
                yield sse(ev)
            if batch:
                idle = 0.0
            if r.state["run"]["state"] == "ended" and cursor >= r.state["seq"]:
                return  # nothing follows the ended event
            if once or await request.is_disconnected():
                return
            idle += STREAM_EVERY_S
            if idle >= PING_S:
                idle = 0.0
                yield ": ping\n\n"
            await asyncio.sleep(STREAM_EVERY_S)
            await asyncio.to_thread(r.refresh)
            if not r.can_resume(cursor):  # the window moved past a slow reader
                snap = r.snapshot()
                cursor = snap["seq"]
                yield sse(snap)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-store", "x-accel-buffering": "no"})


@router.get("/health")
def get_health() -> dict[str, Any]:
    """The host the fixer runs on, sampled now: CPU load (all cores, 0 to 100), 1-minute load and core count, memory used and total, disk free and total in bytes for the mount, and how often a sample goes into the live stream."""
    return {"at": ingest.now_iso(), **health.sample(), "intervalS": ingest.INGEST.health_s}


@router.post("/health/interval")
async def set_health_interval(request: Request) -> dict[str, Any]:
    """Set how often a health sample goes into the live stream: `seconds`, 1 to 5 (the contract's ceiling). Kept until the console restarts."""
    b = await _body(request)
    try:
        seconds = float(b.get("seconds"))
    except (TypeError, ValueError):
        raise HTTPException(400, "seconds: a number from 1 to 5") from None
    return {"ok": True, "intervalS": ingest.INGEST.set_health_interval(seconds)}


@router.post("/kill")
async def kill(request: Request) -> JSONResponse:
    """The kill switch: stop the autonomous fixer now. Needs `confirm: true` and a `reason` (why it is being stopped); `run` names the run (default: the live one). Records the kill on the run's stream and raises the fixer-watch.kill alert."""
    b = await _body(request)
    reason = b.get("reason").strip() if isinstance(b.get("reason"), str) else ""
    if b.get("confirm") is not True or len(reason) < REASON_MIN:
        return JSONResponse({"ok": False, "code": "confirmation_required",
                             "message": "Stopping the fixer ends its run. Send confirm: true and a reason (a few words on why)."}, status_code=400)
    want = b.get("run") if isinstance(b.get("run"), str) and b.get("run") not in ("", "current") else ""
    live = current_id()
    if want and want != live:
        return JSONResponse({"ok": False, "code": "not_live", "phase": "refused", "run": want, "message": f"Run {want} is not the live run: there is nothing to stop."}, status_code=409)
    user = getattr(request.state, "axf_user", None)
    by = str(getattr(user, "name", "") or "console")
    r = await asyncio.to_thread(ingest.INGEST.kill, by, reason)
    if r.get("phase") in ("done", "refused") and r.get("run"):
        done = r["phase"] == "done"
        r["alerted"] = alert(TYPE_KILL, f"fixer-watch:kill:{r['run']}", "warning" if done else "error",
                             "The autonomous fixer was stopped with the kill switch" if done else "The kill switch could not stop the autonomous fixer",
                             f"{reason} (by {by})" if done else f"{r.get('message', '')} Reason given: {reason}", r["run"])
    return JSONResponse(r, status_code=200 if r.get("ok") else 409)


@router.get("/source")
def get_source() -> dict[str, Any]:
    """Which fixer the page watches: the run id in hand, the paths of its output log and plan log and whether each is there, its caps, and whether a way to stop it is set up. No secrets."""
    src = ingest.INGEST.source()
    stoppable = bool(callable(src.get("stopper")) or src.get("stop") or src.get("unit") or src.get("session"))
    return {"run": ingest.run_id_for(src), "title": src.get("title", ""),
            "output": {"path": src.get("output", ""), "exists": bool(src.get("output")) and os.path.exists(src["output"])},
            "plan": {"path": src.get("plan", ""), "exists": bool(src.get("plan")) and os.path.exists(src["plan"])},
            "capMs": src.get("capMs", 0), "capUsd": src.get("capUsd", 0), "stoppable": stoppable,
            "configured": bool(src.get("output") or src.get("plan"))}
