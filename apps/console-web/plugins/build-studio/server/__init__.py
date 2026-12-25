"""Build Studio (server part): plans, the orchestrator and the archive in one plugin, one store (build-studio@1).

Mounted at /api/plugins/build-studio/ (console token on every route, 404 while off). plugin-commands@1 makes every
route below an MCP tool, a REST command and an `axf build-studio <command>` CLI call; the page's actions are the same
routes, so a click, a voice command and an agent all go through one set of rules (model.py, contract.json).

  GET    state | item/{id} | queue | contract | archive | archive/{id} | pipeline/status | pipeline/next
  GET    pipeline/running | pipeline/groups                                  what a pipeline on another host reads
  GET    test-log | test-log/{id}                                             the test lane's runs (one row per run, its events)
  POST   add | edit | remove | undo | duplicate | move                         plans
  POST   step-add | step-edit | step-remove | step-move | step-done           steps
  POST   send | recall | queue-move                                           status: planned → pending | queued (lane: live | test), recall; queue order
  POST   pipeline/queue-limit                                                 the queue limit (a send past it is refused: Queue full)
  POST   archive-item | unarchive | archive-send ; DELETE archive/{id}        the archive (moves are one transaction)
  POST   import                                                               the one-time archive import (idempotent)
  POST   pipeline/report                                                      the pipeline's reports (PIPELINE.md)
  POST   pipeline/pause | pipeline/resume | pipeline/cap                      the brake: pause, builds at once (range: contract.json)
  POST   pipeline/step-slots                                                  step slots: step runs at once across every build
  POST   pipeline/step-cap | pipeline/loop-check                              the step time cap; the loop check's limits
  POST   step-kill | step-keep | pipeline/time-check                          Kill it / Keep going on a running step; the clock's pass now
  GET    pipeline/kills                                                       the running steps asked to stop (what the pipeline stops)

Lanes (contract.json → lanes): `pipeline/next`, `pipeline/running`, `pipeline/pause` and `pipeline/resume` take `lane`
(live, the default, or test). The test lane is its own queue, pause and slot: real builds through the installed
pipeline that never touch the live line and never land on main; every run is a row in the test log.
  GET    rules | rules/brief                                                  the rules table; what a build reads
  POST   rule-add | rule-edit | rule-on | rule-scope | rule-move | rule-remove | rule-undo | rules-seed   the rules
  GET    apps                                                                 the app list (apps.py): id, name, description
  POST   app-add | app-edit | app-remove                                      the app list; a 'new app' plan adds its app
  POST   say                                                                  one spoken sentence → the change it means

Capabilities: build-studio@1 (the queue and reports, for the pipeline's adapter) and plans@1 ("put it in a plan for
later": a new planned plan). The pipeline itself is build-pipeline@1 (pipeline.py), provided by the pipeline plugin;
with none switched on queued builds wait.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import plugin_services

from . import apps as A
from . import importer
from . import model as M
from . import pipeline as P
from . import rules as R
from .store import LOCK, counts, get

router = APIRouter()
FOLDER = "build-studio"
MAX_BODY = 2 * 1024 * 1024


def _by(request: Request) -> str:
    user = getattr(request.state, "axf_user", None)
    return str(getattr(user, "name", "") or "console")[:120]


async def _body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(413, "body too large")
    try:
        body = json.loads(raw or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "the body must be JSON") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "the body must be a JSON object")
    return body


def _fail(e: M.Refused) -> HTTPException:
    return HTTPException({"not_found": 404, "conflict": 409, "invalid": 400}.get(e.code, 409), str(e))


def _view(it: dict) -> dict:
    """An item as the page and the tools show it: the item plus what may be done to it now."""
    s = it["status"]
    return {**it, "label": M.STATUS[s]["label"], "tone": M.STATUS[s]["tone"], "stage": M.STATUS[s]["stage"],
            "next": ["planned"] if s in M.ends_of(it) else M.allowed_studio(s), "editable": s in M.EDITABLE, "stepsDone": sum(1 for x in it["steps"] if x["done"]),
            # model assignment: the model every step runs on and why (a pick by hand, else the splitter's), and the build's line
            "steps": [{**x, "runsOn": M.step_model(it, x)} for x in it["steps"]], "models": M.build_model(it), "canAssign": s not in M.MODEL_CLOSED, "wasSplit": M.was_split(it),
            "canStop": s in M.IN_PIPELINE and s not in M.ends_of(it) and s not in M.STOP_NEVER and not it.get("stop")}


def _write(fn, request_by: str, say: str = "") -> dict:
    """Run one change on the live store under the lock; a refusal writes nothing."""
    try:
        with get().change() as doc:
            out = fn(doc)
            notes = doc.pop("_notify", None) or []
    except M.Refused as e:
        raise _fail(e) from None
    _dispatch(notes)
    if isinstance(out, dict) and "item" in out and isinstance(out["item"], dict) and out["item"].get("kind") == "plan":
        out["item"] = _view(out["item"])
    if isinstance(out, dict) and isinstance(out.get("rule"), dict) and isinstance(out.get("doc"), dict):
        d = out.pop("doc")
        out["rule"] = R.view(d, out["rule"]) if any(x["id"] == out["rule"]["id"] for x in d["rules"]) else out["rule"]
    return {"ok": True, **(out or {}), **({"say": say} if say and "say" not in (out or {}) else {})}


def _state() -> dict:
    doc = get().load()
    q = [it["id"] for it in M.queue(doc)]
    return {"ok": True, "rev": doc["rev"], "items": [_view(it) for it in doc["items"]], "queue": q, "counts": counts(doc),
            "testQueue": [it["id"] for it in M.queue(doc, "test")], "testControl": M.control(doc, "test"),
            "undo": len(doc["undo"]), "undoLabel": (doc["undo"][-1]["item"].get("title", "") if doc["undo"] else ""), "pipeline": P.status(),
            "control": M.control(doc), **_rules_part(doc), "apps": [A.view(doc, a) for a in doc["apps"]]}


def _rules_part(doc: dict) -> dict:
    return {"rules": [R.view(doc, r) for r in doc["rules"]], "ruleUndo": len(doc["ruleUndo"]),
            "ruleUndoLabel": (doc["ruleUndo"][-1]["rule"].get("title", "") if doc["ruleUndo"] else ""), "ruleScopes": R.SCOPES,
            "rulesSource": R.source_info(doc)}


# ── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/state")
def state() -> dict[str, Any]:
    """Every plan and build (one status each) with what may be done to it now, the queue order, counts by status, the
    undo list's size and the pipeline adapter's state. Never reads the archive."""
    return _state()


@router.get("/item/{id}")
def item(id: str) -> dict[str, Any]:
    """One plan or build by id or by words in its title, with its steps and history."""
    try:
        return {"ok": True, "item": _view(M.find(get().load(), id))}
    except M.Refused as e:
        raise _fail(e) from None


@router.get("/queue")
def queue() -> dict[str, Any]:
    """The queue in the order the pipeline takes it: emergency sends first, then the order they were queued in."""
    doc = get().load()
    return {"ok": True, "queue": [_view(it) for it in M.queue(doc)], "pipeline": P.status()}


@router.get("/contract")
def contract() -> dict[str, Any]:
    """The status contract (statuses, who may move each one where) and the pipeline adapter's state."""
    return {"ok": True, **M.CONTRACT, "pipeline": P.status()}


@router.get("/archive")
def archive(q: str = "", source: str = "", kind: str = "", limit: int = 100, offset: int = 0, order: str = "-archivedAt") -> dict[str, Any]:
    """Archived plans, steps and old build records (newest first): `q` words, `source` set, `kind`, paged. Rows carry
    no item; archive/{id} has the whole thing."""
    return {"ok": True, **get().archive_list(q=q, source=source, kind=kind, limit=limit, offset=max(0, offset), order=order),
            "sets": M.CONTRACT["sourceSets"], "kinds": M.CONTRACT["archiveKinds"]}


@router.get("/archive/{id}")
def archive_one(id: str) -> dict[str, Any]:
    """One archive row with everything it holds (all text, every step, the original record)."""
    r = get().archive_get(id)
    if not r:
        raise HTTPException(404, f"no archive row {id!r}")
    return {"ok": True, "row": r}


@router.get("/pipeline/status")
def pipeline_status() -> dict[str, Any]:
    """Which pipeline adapter answers (the plugin providing build-pipeline@1; `none` while it is off) and what it says."""
    return {"ok": True, "pipeline": P.status()}


def _lane(v: Any) -> str:
    try:
        return M.lane_name(v)
    except M.Refused as e:
        raise _fail(e) from None


def _next(doc: dict, limit: int, lane: str) -> list[dict]:
    return [P.for_pipeline(_view(it), doc) for it in M.take(doc, lane, max(1, min(limit, 50)))]


@router.get("/pipeline/next")
def pipeline_next(limit: int = 1, lane: str = "live") -> dict[str, Any]:
    """The head of one lane's queue (`lane`: live, the default, or test), what a pipeline takes next (emergency sends
    first), each build with the rules it must follow (`rules`, and every step's `brief`)."""
    lane = _lane(lane)
    doc = get().load()
    return {"ok": True, "lane": lane, "control": M.control(doc, lane), "next": _next(doc, limit, lane)}


@router.get("/pipeline/running")
def pipeline_running(lane: str = "live") -> dict[str, Any]:
    """One lane's builds already in the pipeline (splitting … landing; a test build stops holding its slot at built) as
    build-studio@1.running() hands them out (rules, step briefs, step statuses and results), each with its parallel
    `groups`, plus that lane's brake. What the pipeline's driver on the host reads instead of the in-process capability."""
    lane = _lane(lane)
    doc = get().load()
    out = [{**P.for_pipeline(_view(it), doc), "groups": M.parallel_groups(it["steps"])} for it in M.active_in(doc, lane)]
    return {"ok": True, "lane": lane, "control": M.control(doc, lane), "running": out}


@router.get("/test-log")
def test_log(build: str = "", state: str = "", limit: int = 50) -> dict[str, Any]:
    """The test lane's runs, newest first, without their events: `build` id, `state` (running, built, failed, landed,
    recalled), at most `limit`. Every trip of a test-lane build through the pipeline is one run."""
    return {"ok": True, **get().test_log_list(build=build, state=state, limit=limit), "states": M.CONTRACT["lanes"]["testLog"]["states"]}


@router.get("/test-log/{id}")
def test_log_one(id: str) -> dict[str, Any]:
    """One test-lane run with every event: who sent it, each status move, step result, PR, CI read and fix PR, and how it ended."""
    r = get().test_log_get(id)
    if not r:
        raise HTTPException(404, f"no test run {id!r}")
    return {"ok": True, "run": r}


@router.get("/pipeline/groups")
def pipeline_groups(id: str = "") -> dict[str, Any]:
    """One build's steps in parallel groups (steps that share a file never share a group, order kept): ?id=<build>."""
    try:
        return {"ok": True, "id": id, "groups": M.parallel_groups(M.find(get().load(), id)["steps"])}
    except M.Refused as e:
        raise _fail(e) from None


def _pause_say(lane: str, paused: bool) -> str:
    where = "The test lane" if lane == "test" else "The pipeline"
    return f"{where} is paused: nothing new starts there." if paused else f"{where} is running again."


@router.post("/pipeline/pause")
async def pipeline_pause(request: Request) -> dict[str, Any]:
    """Pause one lane: {why?, lane?: live (default) | test}. No new build starts there (pipeline/next hands out nothing,
    a starting report is refused); builds already started keep reporting. The other lane is never touched."""
    b, by = await _body(request), _by(request)
    lane = _lane(b.get("lane"))
    return _write(lambda d: {"control": M.set_paused(d, True, by=by, why=b.get("why") or "", lane=lane)}, by, _pause_say(lane, True))


@router.post("/pipeline/resume")
async def pipeline_resume(request: Request) -> dict[str, Any]:
    """Resume one lane: {why?, lane?: live (default) | test}: its queued builds may start again, up to its cap."""
    b, by = await _body(request), _by(request)
    lane = _lane(b.get("lane"))
    return _write(lambda d: {"control": M.set_paused(d, False, by=by, why=b.get("why") or "", lane=lane)}, by, _pause_say(lane, False))


def _cap_say(c: dict) -> str:
    return f"Builds at once: {c['cap']}. {c['active']} running now{', the queue waits until enough finish' if c['active'] > c['cap'] else ''}."


@router.post("/pipeline/cap")
async def pipeline_cap(request: Request) -> dict[str, Any]:
    """Set how many builds may run at once: {cap (1 to 5, contract.json → pipelineControl.cap), why?}. Takes effect on
    the driver's next pass; lowering it never stops a running build (the queue just waits). Logged: who, when, from, to."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"control": M.set_cap(d, b.get("cap"), by=by, why=b.get("why") or "")}, by)
    return {**r, "say": _cap_say(r["control"])}


def _slots_say(c: dict) -> str:
    sl = c["stepSlots"]
    return (f"Step slots: {sl['total']}. {sl['used']} step run{'' if sl['used'] == 1 else 's'} going now"
            f"{', nothing new starts until enough finish' if sl['over'] else ''}.")


@router.post("/pipeline/step-slots")
async def pipeline_step_slots(request: Request) -> dict[str, Any]:
    """Set how many step runs may go at once in total across every build, both lanes: {slots (1 to 12, contract.json →
    pipelineControl.stepSlots; default 6), why?}. A step starts only in a free slot; lowering it never stops a running
    step. Logged: who, when, from, to."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"control": M.set_step_slots(d, b.get("slots"), by=by, why=b.get("why") or "")}, by)
    return {**r, "say": _slots_say(r["control"])}


# ── the step time cap and the loop check (model.py; contract.json → pipelineControl.stepCap, loopCheck) ───────────────

POPUP = "axf.popup@1"
POPUP_SOURCE = "build-studio.step-cap"


def _cap_time_say(c: dict) -> str:
    sc = c["stepCap"]
    n = len(sc["over"])
    return f"Step time cap: {sc['minutes']} min. {n} step{'' if n == 1 else 's'} over it now" + (": you get asked on your phone, nothing is stopped for it." if n else ".")


def _loop_say(c: dict) -> str:
    lc = c["loopCheck"]
    return (f"Loop check: stopped after the same thing {lc['repeats']} times in a row, the same error {lc['errors']} times, "
            f"or no progress for {lc['stallMinutes']} min.")


def _step_say(it: dict, step: Any, what: str) -> str:
    i, st = M.find_step(it, step)
    return f"Step {i + 1} of {it['title']} ({st['title']}): {what}"


def _popup_answer(rec: dict) -> None:
    """Brett's tap on a step-cap pop-up: Kill it stops the step; Keep going lets it run another cap. No answer (the
    pop-up timed out) = it keeps running; the next ask comes a cap after the last one."""
    a = rec.get("answer") or {}
    if a.get("how") != "tap":
        return
    item_id, _, step = str(rec.get("ref") or "").partition("|")
    who = str((a.get("by") or {}).get("who") or "Brett")[:120]
    try:
        if a.get("button") == "kill":
            _write(lambda d: {"item": M.step_kill(d, item_id, step, by=who, why="Kill it (phone)", via="phone")}, who)
        elif a.get("button") == "keep-going":
            _write(lambda d: {"item": M.step_keep(d, item_id, step, by=who, via="phone")}, who)
    except HTTPException:
        pass   # the step ended (or was stopped) before the tap: nothing left to do


def _phone(n: dict) -> str:
    """Raise the pop-up on Brett's phone for one over-time ask or loop stop; '' when Phone Connect isn't there."""
    cap = plugin_services.get(POPUP)
    if cap is None or not hasattr(cap, "ask"):
        return ""
    clip = lambda t, k: t if len(t) <= k else t[:k - 1].rstrip() + "…"   # noqa: E731 — the phone's pop-up takes 600 characters
    where = f"{clip(n['title'], 120)} · step {n['n']}: {clip(n['stepTitle'], 120)}"
    if n["kind"] == "ask":
        spec = {"preset": "step-cap", "message": clip(f"{where}. Running {n['minutes']} min (cap {n['cap']} min). Keep going asks again in {n['cap']} min; no answer keeps it running.", 600),
                "source": POPUP_SOURCE, "ref": f"{n['id']}|{n['step']}"}
        rec = cap.ask(spec, by={"kind": "service", "who": FOLDER, "via": "console"}, on_answer=_popup_answer)
    else:
        spec = {"preset": "loop-stopped", "title": "Step stuck in a loop: stopped", "message": clip(f"{where}. Stuck in a loop: {clip(n.get('what') or '', 240)}. It goes to its normal fix or retry path.", 600),
                "source": POPUP_SOURCE, "ref": f"{n['id']}|{n['step']}"}
        rec = cap.ask(spec, by={"kind": "service", "who": FOLDER, "via": "console"})
    return str((rec or {}).get("id") or "")


def _tell_pipeline(n: dict) -> None:
    """A step asked to stop: the pipeline reads the step's `kill` on its next pass; one that offers kill_step is told now."""
    a = P.adapter()
    if a is not None and hasattr(a, "kill_step"):
        a.kill_step({"id": n["id"], "step": n["step"], "reason": n.get("reason") or n["kind"], "what": n.get("what") or "", "by": n.get("by") or ""})


def _dispatch(notes: list[dict]) -> None:
    """What a write left to tell (model._notify): over-time asks and loop stops go to Brett's phone (popup@1), stops go
    to the pipeline. Never raises into the write that made them (it is already saved)."""
    for n in notes:
        try:
            if n["kind"] in ("ask", "loop"):
                pid = _phone(n)
                if pid and n["kind"] == "ask":
                    def keep_id(d, n=n, pid=pid):
                        it = M.find(d, n["id"])
                        _i, st = M.find_step(it, n["step"])
                        if isinstance(st.get("overtime"), dict):
                            st["overtime"]["popup"] = pid
                        return {}
                    with get().change() as d:
                        keep_id(d)
            if n["kind"] in ("kill", "loop"):
                _tell_pipeline(n)
            if n["kind"] == "resplit":   # models assigned by hand on a build already split: an adapter that re-splits is told now
                a = P.adapter()
                if a is not None and hasattr(a, "resplit"):
                    a.resplit(P.for_pipeline(_view(M.find(get().load(), n["id"])), get().load()))
        except Exception:  # noqa: BLE001 — a missing phone or a broken adapter never undoes the saved change
            pass


@router.post("/pipeline/step-cap")
async def pipeline_step_cap(request: Request) -> dict[str, Any]:
    """Set the step time cap: {minutes (5 to 240; default 30, contract.json → pipelineControl.stepCap), why?}. A step
    running past it is marked over time and Brett is asked on his phone (Kill it / Keep going); it is never stopped just
    for being over time. Logged: who, when, from, to."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"control": M.set_step_cap(d, b.get("minutes"), by=by, why=b.get("why") or "")}, by)
    return {**r, "say": _cap_time_say(r["control"])}


@router.post("/pipeline/loop-check")
async def pipeline_loop_check(request: Request) -> dict[str, Any]:
    """Set the loop check's limits: {repeats? (the same thing in a row, 2 to 50; default 5), errors? (the same error,
    2 to 20; default 3), stallMinutes? (no new file changes or commits, 10 to 480; default 60), why?}. A step that hits
    one is stopped, marked 'Stuck in a loop' and Brett gets a phone pop-up. Each changed limit is logged."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"control": M.set_loop_check(d, {k: b[k] for k in M.LOOP_KEYS if k in b}, by=by, why=b.get("why") or "")}, by)
    return {**r, "say": _loop_say(r["control"])}


@router.post("/step-kill")
async def step_kill(request: Request) -> dict[str, Any]:
    """Kill it: {id, step, why?}: ask the pipeline to stop a running step; it reports the step failed and the step takes
    its normal fix or retry path. Logged on the build (who, when, why)."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"item": M.step_kill(d, b.get("id"), b.get("step"), by=by, why=b.get("why") or "", via=str(b.get("via") or "console"))}, by)
    return {**r, "say": _step_say(r["item"], b.get("step"), "asked to stop. It goes to its normal fix or retry path.")}


@router.post("/step-keep")
async def step_keep(request: Request) -> dict[str, Any]:
    """Keep going: {id, step}: a step over its time cap keeps running; Brett is asked again after another cap."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"item": M.step_keep(d, b.get("id"), b.get("step"), by=by, via=str(b.get("via") or "console"))}, by)
    return {**r, "say": _step_say(r["item"], b.get("step"), f"keeps going; asked again in {M.control(get().load())['stepCap']['minutes']} min.")}


@router.post("/pipeline/time-check")
async def pipeline_time_check(request: Request) -> dict[str, Any]:
    """Run the clock's pass now (the server runs it every minute): over-time steps are marked and asked about, stuck
    ones stopped. {at?} (ISO time; for tests). Returns what it did."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"did": M.time_check(d, str(b.get("at") or ""))}, by)
    return {**r, "say": f"{len(r['did'])} step{'' if len(r['did']) == 1 else 's'} asked about or stopped."}


@router.get("/pipeline/kills")
def pipeline_kills() -> dict[str, Any]:
    """The running steps asked to stop (Kill it, or the loop check): the pipeline stops each run and reports it failed."""
    return {"ok": True, "kills": M.kills(get().load())}


TICK_SECONDS = 60
_ticking = threading.Event()


def _tick_once() -> None:
    doc = get().load()
    if not M.time_check(doc):   # nothing to ask or stop: write nothing
        return
    _write(lambda d: {"did": M.time_check(d)}, "time cap")


def _ticker() -> None:
    while True:
        time.sleep(TICK_SECONDS)
        try:
            _tick_once()
        except Exception:  # noqa: BLE001 — the clock never dies on one bad pass
            pass


def start_clock() -> None:
    """The clock: time_check every minute in this server (one thread, started once; AXF_BUILD_STUDIO_CLOCK=off for tests,
    which run the same pass through POST pipeline/time-check)."""
    if not _ticking.is_set() and os.environ.get("AXF_BUILD_STUDIO_CLOCK", "on") != "off":
        _ticking.set()
        threading.Thread(target=_ticker, name="build-studio-time-cap", daemon=True).start()


# ── plans ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/add")
async def add(request: Request) -> dict[str, Any]:
    """A new plan (always planned): {title, notes?, type? (fix, feature, new-app), app? (framework, console, a plugin or app name), priority?, model?, tags?, scopes? (ui, server, data…: which rules it reads), index? (default the top), steps? [titles]}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.add_plan(d, b.get("title"), b.get("notes") or "", priority=b.get("priority") or "", model=b.get("model") or "",
                                                          tags=b.get("tags"), index=b.get("index"), steps=b.get("steps"), by=by, scopes=b.get("scopes"),
                                                          type=b.get("type"), app=b.get("app"))}, by, "Plan added.")


@router.post("/edit")
async def edit(request: Request) -> dict[str, Any]:
    """Change a plan: {id, patch: {title?, notes?, type?, app?, priority?, model?, tags?, scopes?}}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.edit_plan(d, b.get("id"), b.get("patch") or {}, by)}, by, "Saved.")


@router.post("/remove")
async def remove(request: Request) -> dict[str, Any]:
    """Remove a plan that hasn't started: {id}. Undo brings it back where it was."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.remove_plan(d, b.get("id"), by)}, by, "Removed. Undo brings it back.")


@router.post("/undo")
async def undo(request: Request) -> dict[str, Any]:
    """Bring back the newest removed plan or step, where it was."""
    by = _by(request)
    return _write(lambda d: M.undo(d, by), by, "Back where it was.")


@router.post("/duplicate")
async def duplicate(request: Request) -> dict[str, Any]:
    """A planned copy of a plan with all its steps, right below it: {id}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.duplicate_plan(d, b.get("id"), by)}, by, "Duplicated.")


@router.post("/move")
async def move(request: Request) -> dict[str, Any]:
    """Reorder a plan in the Plans list: {id, index} or {id, delta: -1 | 1}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.move_plan(d, b.get("id"), b.get("index"), b.get("delta"))}, by)


# ── steps ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/step-add")
async def step_add(request: Request) -> dict[str, Any]:
    """A step anywhere in a plan: {id, title, text?, before? | after? (step id, number or words) | at? (index, default the end), model?, files?}."""
    b, by = await _body(request), _by(request)

    def run(d):
        it, st = M.add_step(d, b.get("id"), b.get("title"), b.get("text") or "", at=b.get("at"), before=b.get("before"), after=b.get("after"),
                            model=b.get("model") or "", files=b.get("files"))
        return {"item": it, "step": st}
    return _write(run, by, "Step added.")


@router.post("/step-edit")
async def step_edit(request: Request) -> dict[str, Any]:
    """Change a step: {id, step, patch: {title?, text?, model?, done?, files?}}."""
    b, by = await _body(request), _by(request)

    def run(d):
        it, st = M.edit_step(d, b.get("id"), b.get("step"), b.get("patch") or {})
        return {"item": it, "step": st}
    return _write(run, by, "Step saved.")


@router.post("/step-remove")
async def step_remove(request: Request) -> dict[str, Any]:
    """Remove a step: {id, step}. Undo brings it back where it was."""
    b, by = await _body(request), _by(request)

    def run(d):
        it, st = M.remove_step(d, b.get("id"), b.get("step"), by)
        return {"item": it, "step": st}
    return _write(run, by, "Step removed. Undo brings it back.")


@router.post("/step-move")
async def step_move(request: Request) -> dict[str, Any]:
    """Reorder a step ({id, step, index} or {delta: -1 | 1}) or move it to another plan ({to, index?})."""
    b, by = await _body(request), _by(request)

    def run(d):
        it, st = M.move_step(d, b.get("id"), b.get("step"), to=b.get("to"), index=b.get("index"), delta=b.get("delta"))
        return {"item": it, "step": st}
    return _write(run, by)


@router.post("/step-done")
async def step_done(request: Request) -> dict[str, Any]:
    """Mark a step done or not: {id, step, done?} (no `done` toggles it)."""
    b, by = await _body(request), _by(request)

    def run(d):
        it = M.find(d, b.get("id"))
        _i, cur = M.find_step(it, b.get("step"))
        it, st = M.edit_step(d, it["id"], cur["id"], {"done": (not cur["done"]) if b.get("done") is None else bool(b.get("done"))})
        return {"item": it, "step": st}
    return _write(run, by)


# ── model assignment (model.assign_models): the splitter picks per step; a pick by hand wins ──────────────────────────

def _models_say(r: dict) -> str:
    it = r["item"]
    if not r["changed"]:
        return f"Nothing changed: {it['title']} already had those models."
    return ("Assigned: " + "; ".join(r["changed"]) + "."
            + (f" {it['title']} was already split, so it was split again with the assigned models." if r["resplit"] else ""))


@router.get("/models")
def models(id: str = "") -> dict[str, Any]:
    """The Model dialog's data for one plan or build (`id`: its id or words of its title): the build's pick and, for
    every step, the model it runs on, who decided (step = picked by hand, build = the build's pick, auto = the
    splitter), the splitter's suggestion and why."""
    try:
        return {"ok": True, **M.models_view(M.find(get().load(), id))}
    except M.Refused as e:
        raise _fail(e) from None


@router.post("/models-assign")
async def models_assign(request: Request) -> dict[str, Any]:
    """Assign models by hand: {id, build?: fable | opus | auto, steps?: {step id, number or words: fable | opus | auto}}.
    `build` is the default for the whole build, a step's pick overrides it, and any pick by hand wins over the
    splitter's own pick (auto = no pick: the splitter decides). A build that was already split is split again with
    the assignments; a step that is running or has run keeps its model."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: M.assign_models(d, b.get("id"), build=b.get("build"), steps=b.get("steps"), by=by), by)
    return {**r, "models": M.models_view(r["item"]), "say": _models_say(r)}


# ── status ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _send(d: dict, ref: Any, to: str, emergency: bool, by: str, lane: str = "live", land: bool = False, limit: Any = None) -> dict:
    it = M.send(d, ref, to, emergency=emergency, by=by, lane=lane, land=land, limit=limit)
    if to == "queued":
        P.hand_over(it, "accept", d)
    return it


@router.post("/send")
async def send(request: Request) -> dict[str, Any]:
    """Send a plan on: {id, to: pending | queued, emergency? (queued at the front), lane?: live (default) | test,
    land? (test lane only)}. planned → pending | queued, pending → queued. `lane: test` queues it in the test lane: a
    real build through the pipeline in its own queue and slot, never the live line, every run in the test log; it is
    over at built and never lands on main, unless `land: true` (the happy-path drill), then it lands once CI is green.
    A send to the live queue past the queue limit is refused (409 'Queue full (N of N)…') and nothing is queued;
    `limit` raises the queue limit to it first and queues the build in the same write (the pop-up's Raise and queue)."""
    b, by = await _body(request), _by(request)
    to, em, lane, land = str(b.get("to") or ""), bool(b.get("emergency")), _lane(b.get("lane")), bool(b.get("land"))
    limit = b.get("limit")
    return _write(lambda d: {"item": _send(d, b.get("id"), to, em, by, lane, land, limit)}, by,
                  "Queued at the front as an emergency." if em else (("Sent to the test lane to land." if land else "Sent to the test lane.") if lane == "test" else f"Sent to {to}.")
                  + (f" {P.WAITING}." if to == "queued" and not P.status().get("built") else ""))


def _recall(d: dict, ref: Any, to: str, by: str, why: str = "") -> dict:
    """recall on the store, and the pipeline told (adapter.recall) when it had the build: queued, or running (a stop)."""
    frm = M.find(d, ref)["status"]
    it = M.recall(d, ref, to, by=by, why=why)
    if frm == "queued" or it.get("stop"):
        P.hand_over(it, "recall")
    return it


@router.post("/recall")
async def recall(request: Request) -> dict[str, Any]:
    """Pull back anything not started: {id, to?: planned (default) | pending, why?}; a failed build is re-planned. A
    running build is stopped cleanly: it gets `stop` and the pipeline stops its runs, closes its PRs, deletes its
    branches and worktrees, then reports it back to `to` (contract.json → pipelineControl.stop)."""
    b, by = await _body(request), _by(request)
    out = _write(lambda d: {"item": _recall(d, b.get("id"), str(b.get("to") or "planned"), by, str(b.get("why") or ""))}, by, "Recalled.")
    if (out.get("item") or {}).get("stop"):
        out["say"] = "Stopping: the pipeline stops its runs and clears its PRs, branches and worktrees, then it is back to " + out["item"]["stop"]["to"] + "."
    return out


@router.post("/queue-move")
async def queue_move(request: Request) -> dict[str, Any]:
    """Move a queued build in its queue: {id, place (1 to N) | to: front | back | delta: -1 | 1}. Only a queued build
    moves (one that has started is refused); emergency sends stay ahead of the rest. The pipeline takes the new order.
    Logged on the build's history (who, when, from place, to place)."""
    b, by = await _body(request), _by(request)
    try:
        delta = int(b.get("delta") or 0)
    except (TypeError, ValueError):
        delta = 0
    r = _write(lambda d: {"item": M.move_queue(d, b.get("id"), b.get("place"), to=str(b.get("to") or ""), delta=delta, by=by)}, by)
    return {**r, "say": _place_say(r["item"])}


def _place_say(it: dict) -> str:
    try:
        pl = M.queue_places(get().load(), it["id"])
    except M.Refused:
        return f"{it['title']} moved."
    return f"{it['title']} is number {pl['place']} of {pl['size']} in the queue."


def _qlimit_say(c: dict) -> str:
    q = c["queueLimit"]
    return f"Queue limit: {q['limit']}. {q['count']} queued now" + (", the queue is full: new sends wait until it is under the limit." if q["full"] else ".")


@router.post("/pipeline/queue-limit")
async def pipeline_queue_limit(request: Request) -> dict[str, Any]:
    """Set how many builds may sit in the live queue at once: {limit (1 to 100; default 20, contract.json →
    pipelineControl.queueLimit), why?}. A send past it is refused (Queue full); lowering it never unqueues a build.
    Logged: who, when, from, to."""
    b, by = await _body(request), _by(request)
    r = _write(lambda d: {"control": M.set_queue_limit(d, b.get("limit"), by=by, why=b.get("why") or "")}, by)
    return {**r, "say": _qlimit_say(r["control"])}


# ── the archive ───────────────────────────────────────────────────────────────────────────────────────────────────────

ARCHIVABLE = M.EDITABLE | {"landed"}


@router.post("/archive-item")
async def archive_item(request: Request) -> dict[str, Any]:
    """Move a plan (or one of its steps, with `step`) to the archive table: {id, step?, reason?}. One transaction."""
    b, by = await _body(request), _by(request)
    return _archive(b.get("id"), b.get("step"), str(b.get("reason") or ""), by)


def _archive(ref: Any, step_ref: Any, reason: str, by: str) -> dict:
    st = get()
    try:
        with LOCK:
            doc = st.load()
            it = M.find(doc, ref)
            if step_ref:
                M._editable(it, "changed")
                i, step = M.find_step(it, step_ref)
                it["steps"].pop(i)
                M._touch(it)
                row = M.archive_row(step, kind="step", source_set="build-studio", by=by, reason=reason, row_id=M.archive_id("bs", it["id"], step["id"]), plan=it)
            else:
                if it["status"] not in ARCHIVABLE:
                    raise M.Refused(f"{it['title']!r} is {it['status']}: the pipeline has it, so it can't be archived now")
                if it["status"] == "queued":
                    P.hand_over(it, "recall")
                doc["items"].pop(M.index_of(doc, it["id"]))
                row = M.archive_row(it, kind="plan", source_set="build-studio", by=by, reason=reason, row_id=M.archive_id("bs", it["id"]))
            if st.archive_get(row["id"]):
                row["id"] = M.archive_id("bs", it["id"], M.new_id("a"))
            st.move(doc, put=[row])
    except M.Refused as e:
        raise _fail(e) from None
    return {"ok": True, "row": {k: row[k] for k in ("id", "kind", "title", "sourceSet", "archivedAt")}, "say": f"Archived {row['title']}."}


def _restore(d: dict, row: dict, by: str) -> dict:
    it = M.from_archive(row, by)
    if any(x["id"] == it["id"] for x in d["items"]):
        it["id"] = M.new_id("p")
    d["items"].insert(0, it)
    return it


@router.post("/unarchive")
async def unarchive(request: Request) -> dict[str, Any]:
    """An archive row back to Plans as a planned plan (a step comes back as its own plan): {id}. One transaction."""
    b, by = await _body(request), _by(request)
    return _archive_out(str(b.get("id") or ""), by, None, False)


@router.post("/archive-send")
async def archive_send(request: Request) -> dict[str, Any]:
    """Straight from the archive to pending or queued: {id, to: pending | queued, emergency?}. One transaction."""
    b, by = await _body(request), _by(request)
    return _archive_out(str(b.get("id") or ""), by, str(b.get("to") or ""), bool(b.get("emergency")))


def _archive_out(row_id: str, by: str, to: str | None, emergency: bool) -> dict:
    st = get()
    try:
        with LOCK:
            row = st.archive_get(row_id)
            if not row:
                raise M.Refused(f"no archive row {row_id!r}", "not_found")
            doc = st.load()
            it = _restore(doc, row, by)
            if to:
                it = _send(doc, it["id"], to, emergency, by)
            st.move(doc, delete=[row_id])
    except M.Refused as e:
        raise _fail(e) from None
    return {"ok": True, "item": _view(it), "say": f"Back in Plans as {it['status']}."}


@router.delete("/archive/{id}")
async def archive_delete(id: str, request: Request) -> dict[str, Any]:
    """Delete an archive row forever. This cannot be undone."""
    st = get()
    if not st.archive_get(id):
        raise HTTPException(404, f"no archive row {id!r}")
    st.move(None, delete=[id])
    return {"ok": True, "deleted": id, "say": "Deleted forever."}


@router.post("/import")
async def import_archive(request: Request) -> dict[str, Any]:
    """The one-time archive import: {sources: [{set, path, format: plan-tree | builds-dump}], dryRun?}. Idempotent: rows
    already in the archive are skipped. Paths are files the console server can read."""
    b = await _body(request)
    try:
        return importer.run(get(), b.get("sources") or [], dry_run=bool(b.get("dryRun")))
    except (M.Refused, OSError, ValueError) as e:
        raise HTTPException(400, f"import: {e}") from None


# ── the pipeline's side ───────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/pipeline/report")
async def pipeline_report(request: Request) -> dict[str, Any]:
    """A report from the pipeline adapter: {id, status?, note?, branch?, pr?, ci?, steps?, fixPr?, merged?} (PIPELINE.md).
    Only the moves contract.json gives the pipeline are accepted."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.pipeline_report(d, b, by)}, by)


# ── the rules table (rules.py): the rules every build reads ───────────────────────────────────────────────────────────

def _rule_write(fn, by: str, say: str = "") -> dict:
    """One change to the rules under the lock; the answer carries the rule as the page shows it."""
    def run(d):
        out = fn(d)
        return {**(out if isinstance(out, dict) and "rule" in out else {"rule": out}), "doc": d}
    return _write(run, by, say)


@router.get("/rules")
def rules() -> dict[str, Any]:
    """Every rule in order (on and off) with its number, scopes and who changed it last, the scopes a rule can apply to
    and the undo list's size."""
    return {"ok": True, **_rules_part(get().load())}


@router.get("/rules/brief")
def rules_brief(scopes: str = "") -> dict[str, Any]:
    """What a build reads: the rules that are on, in order, for `scopes` (comma-separated: ui,server,data…; none = every
    rule that is on), and the text that heads every step's brief."""
    rs = R.rules_for(get().load(), [s for s in scopes.split(",") if s.strip()] or None)
    return {"ok": True, "rules": rs, "brief": R.brief(rs)}


@router.post("/rule-add")
async def rule_add(request: Request) -> dict[str, Any]:
    """A new rule (on): {title, text?, why?, appliesTo? [all | ui | server | data | any slug] (default all), on?, index? (default the end)}."""
    b, by = await _body(request), _by(request)
    return _rule_write(lambda d: R.add(d, b.get("title"), b.get("text") or "", why=b.get("why") or "", applies_to=b.get("appliesTo"),
                                       on=b.get("on", True), index=b.get("index"), by=by), by, "Rule added.")


@router.post("/rule-edit")
async def rule_edit(request: Request) -> dict[str, Any]:
    """Change a rule: {id (id, number or title words), patch: {title?, text?, why?, appliesTo?, on?}}."""
    b, by = await _body(request), _by(request)
    return _rule_write(lambda d: R.edit(d, b.get("id"), b.get("patch") or {}, by), by, "Rule saved.")


@router.post("/rule-on")
async def rule_on(request: Request) -> dict[str, Any]:
    """Turn a rule on or off: {id, on?} (no `on` flips it). Only rules that are on reach a build."""
    b, by = await _body(request), _by(request)
    r = _rule_write(lambda d: R.set_on(d, b.get("id"), b.get("on"), by), by)
    return {**r, "say": f"{r['rule']['title']} is {'on' if r['rule']['on'] else 'off'}."}


@router.post("/rule-scope")
async def rule_scope(request: Request) -> dict[str, Any]:
    """Add or remove one scope of a rule: {id, scope (all | ui | server | data | any slug), on?} (no `on` flips it)."""
    b, by = await _body(request), _by(request)
    r = _rule_write(lambda d: R.toggle_scope(d, b.get("id"), str(b.get("scope") or ""), b.get("on"), by), by)
    return {**r, "say": f"{r['rule']['title']} applies to {', '.join(r['rule']['scopeLabels']).lower()}."}


@router.post("/rule-move")
async def rule_move(request: Request) -> dict[str, Any]:
    """Reorder a rule: {id, index} or {id, delta: -1 | 1}. The order is the order every brief lists them in."""
    b, by = await _body(request), _by(request)
    return _rule_write(lambda d: R.move(d, b.get("id"), b.get("index"), b.get("delta")), by)


@router.post("/rule-remove")
async def rule_remove(request: Request) -> dict[str, Any]:
    """Delete a rule: {id}. Undo (rule-undo) brings it back where it was."""
    b, by = await _body(request), _by(request)
    return _rule_write(lambda d: R.remove(d, b.get("id"), by), by, "Rule deleted. Undo brings it back.")


@router.post("/rule-undo")
async def rule_undo(request: Request) -> dict[str, Any]:
    """Bring back the newest deleted rule, where it was."""
    by = _by(request)
    return _rule_write(lambda d: R.undo(d, by), by, "Rule back where it was.")


@router.post("/rules-seed")
async def rules_seed(request: Request) -> dict[str, Any]:
    """Bring in the framework rules (framework/schemas/framework-rules.json) never brought in. The store does this on
    every load, so this only answers what is new; idempotent, and a framework rule that was deleted stays deleted."""
    by = _by(request)
    out = _write(lambda d: {"added": [r["id"] for r in R.seed(d, by)], "rules": len(d["rules"])}, by)
    return {**out, "say": f"Seeded {len(out['added'])} rule{'' if len(out['added']) == 1 else 's'}." if out["added"] else "Already seeded; nothing added."}


# ── the app list (apps.py): the apps a plan can be built in ───────────────────────────────────────────────────────────

@router.get("/apps")
def apps() -> dict[str, Any]:
    """The app list: every app a plan can be built in (id, name, description, where it came from, how many plans name
    it). Seeded with the framework, the console and Media Drop; a 'new app' plan adds its app."""
    doc = get().load()
    return {"ok": True, "apps": [A.view(doc, a) for a in doc["apps"]]}


def _app_write(fn, by: str, say) -> dict:
    """One change to the app list under the lock; the answer carries the app as the page shows it."""
    def run(d):
        a = fn(d)
        return {"app": A.view(d, a)}
    r = _write(run, by)
    return {**r, "say": say(r["app"])}


@router.post("/app-add")
async def app_add(request: Request) -> dict[str, Any]:
    """Add an app to the app list: {name, description?, id? (default: the name as a slug, "Media Drop" → media-drop)}."""
    b, by = await _body(request), _by(request)
    return _app_write(lambda d: A.add(d, b.get("name"), b.get("description") or "", app_id=b.get("id"), by=by), by, lambda a: f"{a['name']} is in the app list.")


@router.post("/app-edit")
async def app_edit(request: Request) -> dict[str, Any]:
    """Change an app in the app list: {id (id or name), patch: {name?, description?}}. Its id never changes."""
    b, by = await _body(request), _by(request)
    return _app_write(lambda d: A.edit(d, b.get("id"), b.get("patch") or {}, by), by, lambda a: f"Saved {a['name']}.")


@router.post("/app-remove")
async def app_remove(request: Request) -> dict[str, Any]:
    """Take an app off the app list: {id (id or name)}. Plans that name it keep their app; app-add puts it back."""
    b, by = await _body(request), _by(request)
    return _app_write(lambda d: A.remove(d, b.get("id")), by, lambda a: f"{a['name']} is off the app list.")


# ── voice ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

SAY = [
    (r"^(?:set|change|make) (?:the )?queue (?:limit|size|cap) (?:to )?(?P<n>\w+)$", "queue-limit"),
    (r"^(?:raise|increase) (?:the )?queue limit(?: to (?P<n>\w+))? and queue (?P<plan>.+)$", "queue-raise"),
    (r"^(?:move|put) (?P<plan>.+?) (?:to |at )?(?:number |place |position |#)(?P<n>\w+) in (?:the )?queue$", "queue-place"),
    (r"^(?:move|put) (?P<plan>.+?) (?:first|to the front of the queue|at the front of the queue)(?: in (?:the )?queue)?$", "queue-front"),
    (r"^(?:move|put) (?P<plan>.+?) (?:last|to the back of the queue|at the back of the queue|to the end of the queue)(?: in (?:the )?queue)?$", "queue-back"),
    (r"^(?:pause|stop|hold) (?:the )?test lane$", "test-pause"),
    (r"^(?:resume|restart|unpause|start) (?:the )?test lane$", "test-resume"),
    (r"^(?:send |queue )?(?P<plan>.+?) (?:to|in|into) the test lane and (?:land|merge) it$", "test-send-land"),
    (r"^(?:send |queue )?(?P<plan>.+?) (?:to|in|into) the test lane$|^test (?P<plan2>.+?) in the test lane$", "test-send"),
    (r"^(?:pause|stop|hold) (?:the )?pipeline$", "pause"),
    (r"^(?:resume|restart|unpause|start) (?:the )?pipeline$", "resume"),
    (r"^(?:set|change|make) (?:the )?(?:builds at once|builds at a time|pipeline (?:cap|limit)|build limit) (?:to )?(?P<cap>\w+)$"
     r"|^(?:run|allow) (?P<cap2>\w+) builds? at (?:once|a time)$", "cap"),
    (r"^(?:set|change|make) (?:the )?(?:step slots|steps at once|step runs at once) (?:to )?(?P<slots>\w+)$"
     r"|^(?:run|allow) (?P<slots2>\w+) step(?: run)?s? at (?:once|a time)$", "slots"),
    (r"^(?:set|change|make) (?:the )?(?:step )?time (?:cap|limit) (?:to )?(?P<mins>\w+)(?: min(?:ute)?s?)?$", "step-cap"),
    (r"^(?:set|change|make) (?:the )?loop (?P<limit>repeats|errors|stall|stall minutes|no progress) (?:to )?(?P<n>\w+)(?: min(?:ute)?s?| times)?$", "loop-check"),
    (r"^(?:kill|stop) (?:that|this|the) step$|^kill it$", "kill-that"),
    (r"^(?:let (?:it|that step|this step) (?:run|keep going)|keep (?:it )?going)$", "keep-that"),
    (r"^(?:kill|stop) step (?P<step>.+?) (?:of|in) (?P<plan>.+)$", "kill-step"),
    (r"^let step (?P<step>.+?) (?:of|in) (?P<plan>.+?) (?:run|keep going)$", "keep-step"),
    (r"^(?:set|change) (?:the )?model (?:of|for) step (?P<step>.+?) (?:of|in) (?P<plan>.+?) to (?P<model>fable|opus|auto|automatic)$"
     r"|^use (?P<model2>fable|opus|auto|automatic) for step (?P<step2>.+?) (?:of|in) (?P<plan2>.+)$", "step-model"),
    (r"^(?:set|change) (?:the )?model (?:of|for) (?P<plan>.+?) to (?P<model>fable|opus|auto|automatic)$"
     r"|^use (?P<model2>fable|opus|auto|automatic) for (?P<plan2>.+)$|^let the splitter pick (?:the models? )?for (?P<plan3>.+)$", "model"),
    (r"^(?:new|add|make|create) (?:a )?plan (?:called |named )?(?P<title>.+)$", "add"),
    (r"^add (?:a )?feature (?P<title>.+) to (?P<app>.+)$", "add-feature"),
    (r"^(?:new|add|make|create) (?:a |an )?(?P<type>fix|feature|new app) (?:for|in) (?P<app>.+?) (?:called|named) (?P<title>.+)$", "add"),
    (r"^(?:new|add|make|create) (?:a |an )?(?P<type>fix|feature|new app)(?: plan)? (?:called |named )?(?P<title>.+)$", "add"),
    (r"^(?:set|change) (?:the )?type of (?P<plan>.+?) to (?:a |an )?(?P<type>fix|feature|new app|none)$|^mark (?P<plan2>.+?) as (?:a |an )?(?P<type2>fix|feature|new app)$", "type"),
    (r"^(?:set|change) (?:the )?app of (?P<plan>.+?) to (?P<app>.+)$", "app"),
    (r"^add (?:a )?step (?P<step>.+?) to (?P<plan>.+)$", "step-add"),
    (r"^(?:recall|stop) (?:the build )?(?P<plan>.+?)(?: to (?P<to>planned|pending))?$", "recall"),
    (r"^(?:send )?(?P<plan>.+?) (?:to the front|as (?:an )?emergency)$|^emergency (?:send )?(?P<plan2>.+)$", "emergency"),
    (r"^(?:send )?(?P<plan>.+?) to (?P<to>pending|queued|the queue)$|^queue (?P<plan2>.+)$", "send"),
    (r"^unarchive (?P<plan>.+)$", "unarchive"),
    (r"^archive (?P<plan>.+)$", "archive"),
    (r"^rename (?P<plan>.+?) to (?P<title>.+)$", "rename"),
    (r"^(?:mark|tick) step (?P<step>.+?) (?:of|in) (?P<plan>.+?) (?P<done>done|not done)$", "step-done"),
    (r"^(?:new|add|make|create) (?:a )?rule (?:called |named )?(?P<title>.+)$", "rule-add"),
    (r"^turn (?P<on>on|off) (?:the )?rule (?P<rule>.+)$|^turn (?:the )?rule (?P<rule2>.+?) (?P<on2>on|off)$", "rule-on"),
    (r"^(?:delete|remove) (?:the )?rule (?P<rule>.+)$", "rule-remove"),
    (r"^(?:remove|delete) (?P<plan>.+)$", "remove"),
    (r"^undo$", "undo"),
    (r"^undo (?:the )?rule$", "rule-undo"),
]


_NUMBERS = {"one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
            "ten": "10", "eleven": "11", "twelve": "12"}


def _say_type(word: str | None) -> str | None:
    """A spoken type ("new app", "none") as its contract id; None when no type was said."""
    w = (word or "").lower().strip()
    return None if not w else "" if w == "none" else w.replace(" ", "-")


def _type_name(type_id: str) -> str:
    return next((t["label"] for t in M.CONTRACT["types"]["list"] if t["id"] == type_id), type_id or "plan").lower()


def _say_app(doc: dict, spoken: str) -> str:
    """A spoken app: the one on the app list it names (id, name or its words), else the words themselves (the field is open)."""
    for words in dict.fromkeys((spoken, re.sub(r"^the\s+", "", spoken, flags=re.I))):
        try:
            return A.find(doc, words)["id"]
        except M.Refused:
            pass
    return spoken


def _app_name(app_id: str) -> str:
    a = A.get(get().load(), app_id)
    return a["name"] if a else app_id


def _step_ref(d: dict, plan: Any, step: Any) -> str:
    """A spoken step (its number, id or title words) as its id in one build."""
    it = M.find(d, plan)
    s = str(step or "").strip()
    if s.isdigit() and 1 <= int(s) <= len(it["steps"]):
        return it["steps"][int(s) - 1]["id"]
    return M.find_step(it, s)[1]["id"]


@router.post("/say")
async def say(request: Request) -> dict[str, Any]:
    """One spoken sentence → the change it means: new plan X, new fix / feature / new app X (for <app> called X),
    add feature X to <app>, set the type of X to fix, set the app of X to <app>, add step Y to X, send X to pending / queued, queue X,
    send X as an emergency, recall X (stop X when it is running), archive X, unarchive X, rename X to Y, mark step N of X done, remove X, undo;
    new rule X, turn on / off rule X, delete rule X, undo rule; pause / resume the pipeline; set builds at once to N;
    set step slots to N; set the step time cap to N (minutes); set loop repeats / errors / stall to N; kill that step,
    let it run (the over-time step still waiting on an answer, asked last; else the one that has run longest); kill step N of X, let step N of X run; send X to the
    test lane (and land it), pause / resume the test lane; move X to number N in the queue, put X first / last, set the
    queue limit to N, raise the queue limit (to N) and queue X (a queue send past the limit says the queue is full);
    set the model of X to fable / opus / auto, use fable for step N of X, let the splitter pick for X (model assignment:
    a build already split is split again with it)."""
    b, by = await _body(request), _by(request)
    text = " ".join(str(b.get("text") or "").strip().rstrip(".!?").split())
    low = text.lower()
    for pat, op in SAY:
        m = re.match(pat, low)
        if not m:
            continue
        g = {k: (text[m.start(k):m.end(k)] if m.group(k) else None) for k in m.groupdict()}
        plan = g.get("plan") or g.get("plan2")
        if op in ("model", "step-model"):
            plan = plan or g.get("plan3")
            word = (g.get("model") or g.get("model2") or "auto").lower().replace("automatic", "auto")
            if op == "model":
                r = _write(lambda d: M.assign_models(d, plan, build=word, by=by), by)
            else:
                step = g.get("step") or g.get("step2") or ""
                r = _write(lambda d: M.assign_models(d, plan, steps={_step_ref(d, plan, _NUMBERS.get(step.lower(), step)): word}, by=by), by)
            return {**r, "understood": True, "say": _models_say(r)}
        if op == "queue-limit":
            word = (g.get("n") or "").lower()
            r = _write(lambda d: {"control": M.set_queue_limit(d, _NUMBERS.get(word, word), by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": _qlimit_say(r["control"])}
        if op == "queue-raise":
            word = (g.get("n") or "").lower()
            ql = M.queue_limit(get().load())
            n = _NUMBERS.get(word, word) if word else min(ql["max"], max(ql["limit"], ql["count"]) + 1)
            r = _write(lambda d: {"item": _send(d, plan, "queued", False, by, limit=n)}, by)
            return {**r, "understood": True, "say": f"Queue limit is {n} now, and {r['item']['title']} is queued."}
        if op in ("queue-place", "queue-front", "queue-back"):
            word = (g.get("n") or "").lower()
            kw = {"place": _NUMBERS.get(word, word)} if op == "queue-place" else {"to": "front" if op == "queue-front" else "back"}
            r = _write(lambda d: {"item": M.move_queue(d, plan, kw.get("place"), to=kw.get("to", ""), by=by)}, by)
            return {**r, "understood": True, "say": _place_say(r["item"])}
        if op in ("test-pause", "test-resume"):
            r = _write(lambda d: {"control": M.set_paused(d, op == "test-pause", by=by, why="said: " + text, lane="test")}, by)
            return {**r, "understood": True, "say": _pause_say("test", op == "test-pause")}
        if op in ("test-send", "test-send-land"):
            r = _write(lambda d: {"item": _send(d, plan, "queued", False, by, "test", op == "test-send-land")}, by)
            return {**r, "understood": True, "say": f"{r['item']['title']} is in the test lane's queue" + (", and lands once CI is green." if op == "test-send-land" else ".")}
        if op in ("pause", "resume"):
            r = _write(lambda d: {"control": M.set_paused(d, op == "pause", by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": "The pipeline is paused: nothing new starts." if op == "pause" else "The pipeline is running again."}
        if op == "cap":
            word = (g.get("cap") or g.get("cap2") or "").lower()
            n = _NUMBERS.get(word, word)
            r = _write(lambda d: {"control": M.set_cap(d, n, by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": _cap_say(r["control"])}
        if op == "slots":
            word = (g.get("slots") or g.get("slots2") or "").lower()
            n = _NUMBERS.get(word, word)
            r = _write(lambda d: {"control": M.set_step_slots(d, n, by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": _slots_say(r["control"])}
        if op == "step-cap":
            word = (g.get("mins") or "").lower()
            r = _write(lambda d: {"control": M.set_step_cap(d, _NUMBERS.get(word, word), by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": _cap_time_say(r["control"])}
        if op == "loop-check":
            key = {"repeats": "repeats", "errors": "errors"}.get((g.get("limit") or "").lower(), "stallMinutes")
            word = (g.get("n") or "").lower()
            r = _write(lambda d: {"control": M.set_loop_check(d, {key: _NUMBERS.get(word, word)}, by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": _loop_say(r["control"])}
        if op in ("kill-that", "keep-that"):
            over = [o for o in M.over_time(get().load()) if not o.get("kill")]
            if not over:
                raise HTTPException(409, "no step is over its time cap right now; say kill step N of a build")
            # "that step": the one still waiting on an answer (asked last), else the one that has run longest
            waiting = sorted((o for o in over if o["asks"] and not o["answer"]), key=lambda o: o["askedAt"], reverse=True)
            o = waiting[0] if waiting else sorted(over, key=lambda o: o["runAt"])[0]
            if op == "kill-that":
                r = _write(lambda d: {"item": M.step_kill(d, o["id"], o["step"], by=by, why="said: " + text, via="voice")}, by)
                return {**r, "understood": True, "say": _step_say(r["item"], o["step"], "asked to stop. It goes to its normal fix or retry path.")}
            r = _write(lambda d: {"item": M.step_keep(d, o["id"], o["step"], by=by, via="voice")}, by)
            return {**r, "understood": True, "say": _step_say(r["item"], o["step"], "keeps going.")}
        if op in ("kill-step", "keep-step"):
            step = _NUMBERS.get((g.get("step") or "").lower(), g.get("step"))
            if op == "kill-step":
                r = _write(lambda d: {"item": M.step_kill(d, plan, _step_ref(d, plan, step), by=by, why="said: " + text, via="voice")}, by)
                return {**r, "understood": True, "say": f"Asked step {step} of {r['item']['title']} to stop. It goes to its normal fix or retry path."}
            r = _write(lambda d: {"item": M.step_keep(d, plan, _step_ref(d, plan, step), by=by, via="voice")}, by)
            return {**r, "understood": True, "say": f"Step {step} of {r['item']['title']} keeps going."}
        if op == "add-feature":
            # "add feature X to <app>": only when the last words name an app on the app list; else it is a feature called all of it
            try:
                app = A.find(get().load(), g["app"])["id"]
            except M.Refused:
                continue
            r = _write(lambda d: {"item": M.add_plan(d, g["title"], by=by, type="feature", app=app)}, by)
            return {**r, "understood": True, "say": f"New feature for {_app_name(app)}: {r['item']['title']}."}
        if op == "add":
            kind, app = _say_type(g.get("type")), g.get("app")
            r = _write(lambda d: {"item": M.add_plan(d, g["title"], by=by, type=kind, app=_say_app(d, app) if app else None)}, by)
            it = r["item"]
            return {**r, "understood": True, "say": f"New {_type_name(it['type']) if kind else 'plan'}{' for ' + _app_name(it['app']) if app else ''}: {it['title']}."}
        if op == "type":
            kind = _say_type(g.get("type") or g.get("type2")) or ""
            r = _write(lambda d: {"item": M.edit_plan(d, plan, {"type": kind}, by)}, by)
            return {**r, "understood": True, "say": f"{r['item']['title']} is a {_type_name(kind)}." if kind else f"{r['item']['title']} has no type now."}
        if op == "app":
            none = g["app"].lower() in ("none", "no app", "nothing")
            r = _write(lambda d: {"item": M.edit_plan(d, plan, {"app": "" if none else _say_app(d, g["app"])}, by)}, by)
            return {**r, "understood": True, "say": f"{r['item']['title']} has no app now." if none else f"{r['item']['title']} is for {_app_name(r['item']['app'])}."}
        if op == "step-add":
            r = _write(lambda d: dict(zip(("item", "step"), M.add_step(d, plan, g["step"]))), by)
            return {**r, "understood": True, "say": f"Added the step to {r['item']['title']}."}
        if op in ("emergency", "send"):
            to = "queued" if op == "emergency" or (g.get("to") or "queued") != "pending" else "pending"
            try:
                r = _write(lambda d: {"item": _send(d, plan, to, op == "emergency", by)}, by)
            except HTTPException as e:
                if not str(e.detail).startswith(M.QUEUE_FULL):
                    raise
                ql = M.queue_limit(get().load())
                return {"ok": False, "understood": True, "queueFull": ql,
                        "say": f"The queue is full, {ql['count']} of {ql['limit']}, so {plan} wasn't queued. Want me to raise the limit? "
                               f"Say: raise the queue limit and queue {plan}."}
            return {**r, "understood": True, "say": f"{r['item']['title']} is {to}{' at the front' if op == 'emergency' else ''}."}
        if op == "recall":
            r = _write(lambda d: {"item": _recall(d, plan, (g.get("to") or "planned").lower(), by)}, by)
            if r["item"].get("stop"):
                return {**r, "understood": True, "say": f"Stopping {r['item']['title']}: its runs, PRs, branches and worktrees go, then it is back to {r['item']['stop']['to']}."}
            return {**r, "understood": True, "say": f"Recalled {r['item']['title']}."}
        if op == "archive":
            doc = get().load()
            try:
                ref = M.find(doc, plan)["id"]
            except M.Refused as e:
                raise _fail(e) from None
            return {**_archive(ref, None, "", by), "understood": True}
        if op == "unarchive":
            hits = get().archive_list(q=plan, limit=1)["rows"]
            if not hits:
                return {"ok": False, "understood": True, "say": f"Nothing in the archive matches {plan}."}
            r = _archive_out(hits[0]["id"], by, None, False)
            return {**r, "understood": True}
        if op == "rename":
            r = _write(lambda d: {"item": M.edit_plan(d, plan, {"title": g["title"]})}, by)
            return {**r, "understood": True, "say": f"Renamed to {r['item']['title']}."}
        if op == "step-done":
            r = _write(lambda d: dict(zip(("item", "step"), M.edit_step(d, plan, g["step"], {"done": g["done"].lower() == "done"}))), by)
            return {**r, "understood": True, "say": "Done." if g["done"].lower() == "done" else "Not done."}
        if op == "remove":
            r = _write(lambda d: {"item": M.remove_plan(d, plan, by)}, by)
            return {**r, "understood": True, "say": f"Removed {r['item']['title']}. Say undo to bring it back."}
        if op == "undo":
            r = _write(lambda d: M.undo(d, by), by)
            return {**r, "understood": True, "say": "Brought it back."}
        if op == "rule-undo":
            r = _rule_write(lambda d: R.undo(d, by), by)
            return {**r, "understood": True, "say": f"{r['rule']['title']} is back."}
        rule = g.get("rule") or g.get("rule2")
        if op == "rule-add":
            r = _rule_write(lambda d: R.add(d, g["title"], by=by), by)
            return {**r, "understood": True, "say": f"New rule: {r['rule']['title']} (on, all builds). Add its text in Build Studio → Rules."}
        if op == "rule-on":
            on = (g.get("on") or g.get("on2") or "").lower() == "on"
            r = _rule_write(lambda d: R.set_on(d, rule, on, by), by)
            return {**r, "understood": True, "say": f"{r['rule']['title']} is {'on' if on else 'off'}."}
        if op == "rule-remove":
            r = _rule_write(lambda d: R.remove(d, rule, by), by)
            return {**r, "understood": True, "say": f"Deleted the rule {r['rule']['title']}. Say undo rule to bring it back."}
    return {"ok": False, "understood": False, "say": "Try: new plan X, new fix X, add feature X to an app, set the type of X to fix, add step Y to X, queue X, send X as an emergency, recall X, archive X, new rule X, turn off rule X."}


# ── capabilities ──────────────────────────────────────────────────────────────────────────────────────────────────────

class BuildStudioService:
    """build-studio@1: what a pipeline adapter (or any plugin) reads and reports, without naming this folder."""

    contract = "build-studio@1"

    def state(self) -> dict:
        return _state()

    def next(self, limit: int = 1, lane: str = "live") -> list[dict]:
        """The builds the pipeline may start now in one lane (live or test): none while that lane is paused, at most its
        cap minus its builds already in the pipeline, plus (live) an emergency send in the emergency lane when every
        slot is full (model.take)."""
        doc = get().load()
        lane = M.lane_name(lane)
        return [P.for_pipeline(_view(it), doc) for it in M.take(doc, lane, limit)]

    def running(self, lane: str = "live") -> list[dict]:
        """One lane's builds already in the pipeline (splitting … landing; a test build is over at built), as the
        pipeline takes them (for_pipeline: rules, step briefs, step statuses and results), so an adapter reads a running
        build without touching the store."""
        doc = get().load()
        return [P.for_pipeline(_view(it), doc) for it in M.active_in(doc, M.lane_name(lane))]

    def control(self, lane: str = "live") -> dict:
        """One lane's brake: {lane, paused, why, by, at, cap, capDefault, capMin, capMax, capLog, fixCap, active, room,
        startable, stepSlots (step runs at once across every build: total, used, free, over, slots, log); live also
        emergencySlots, emergencyActive, emergencyRoom}."""
        return M.control(get().load(), M.lane_name(lane))

    def test_log(self, build: str = "", state: str = "", limit: int = 50) -> dict:
        """The test lane's runs, newest first (no events; test_run(id) has them)."""
        return get().test_log_list(build=build, state=state, limit=limit)

    def test_run(self, run_id: str) -> dict | None:
        return get().test_log_get(run_id)

    def rules(self, scopes: list[str] | None = None) -> list[dict]:
        """The rules a build reads (on, in order, for these scopes): the one read function, rules.rules_for."""
        return R.rules_for(get().load(), scopes)

    def apps(self) -> list[dict]:
        """The app list (id, name, description): the apps a plan can be built in."""
        return [{k: a[k] for k in ("id", "name", "description")} for a in get().load()["apps"]]

    def report(self, report: dict, by: str = "pipeline") -> dict:
        return _write(lambda d: {"item": M.pipeline_report(d, report, by)}, by)

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return M.parallel_groups(M.find(get().load(), item_id)["steps"])

    def step_slots(self, item_id: str = "") -> dict:
        """The step slots (control()'s stepSlots); with `item_id` also what that build may take: the slots left once
        the builds ahead of it in line have taken theirs ({ahead, reserved, freeFor}). A start report past freeFor is refused (409)."""
        return M.step_slots(get().load(), item_id)

    def kills(self) -> list[dict]:
        """The running steps asked to stop (Kill it, or the loop check): stop each run and report the step failed (its
        normal fix or retry path). The same is on each step as `kill` in running()."""
        return M.kills(get().load())

    def step_cap(self) -> dict:
        """The step time cap (minutes, range, log, the steps over it now)."""
        return M.step_cap(get().load())

    def loop_check(self) -> dict:
        """The loop check's limits (repeats, errors, stallMinutes), their ranges, log and the steps stuck now."""
        return M.loop_check(get().load())

    def step_waits(self, item_id: str, step_ids: list[str]) -> list[dict]:
        """The steps of a build that may not start now: a run on the same files is going, or due first in a build ahead
        of it ({step, title, waitingOn: [...]}; [] = they may start). A start report for one of them is refused (409)."""
        return M.step_waits(get().load(), item_id, list(step_ids or []))


class PlansService:
    """plans@1: "put it in a plan for later" (park) is a new planned plan; list / get read Build Studio's plans."""

    contract = "plans@1"

    def list(self) -> list[dict]:
        return [{k: it.get(k) for k in ("id", "title", "status", "type", "app", "priority", "tags", "notes", "updatedAt")} for it in get().load()["items"]]

    def get(self, plan_id: str) -> dict | None:
        return next((p for p in self.list() if p["id"] == plan_id), None)

    def park(self, title: str, summary: str = "", category: str = "", by: str = "") -> dict:
        notes = summary + (f"\n\nCategory: {category}" if category else "")
        return _write(lambda d: {"item": M.add_plan(d, title, notes.strip(), by=by or "plans@1")}, by or "plans@1")


plugin_services.provide("build-studio@1", BuildStudioService(), FOLDER)
start_clock()
plugin_services.provide("plans@1", PlansService(), FOLDER)
