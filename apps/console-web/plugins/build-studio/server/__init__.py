"""Build Studio (server part): plans, the orchestrator and the archive in one plugin, one store (build-studio@1).

Mounted at /api/plugins/build-studio/ (console token on every route, 404 while off). plugin-commands@1 makes every
route below an MCP tool, a REST command and an `axf build-studio <command>` CLI call; the page's actions are the same
routes, so a click, a voice command and an agent all go through one set of rules (model.py, contract.json).

  GET    state | item/{id} | queue | tester | contract | archive | archive/{id} | pipeline/status | pipeline/next
  GET    pipeline/running | pipeline/groups | pipeline/tester                what a pipeline on another host reads
  POST   add | edit | remove | undo | duplicate | move                         plans
  POST   step-add | step-edit | step-remove | step-move | step-done           steps
  POST   send | recall | queue-move                                           status: planned → pending | queued | tester, recall
  POST   archive-item | unarchive | archive-send ; DELETE archive/{id}        the archive (moves are one transaction)
  POST   import                                                               the one-time archive import (idempotent)
  POST   pipeline/report | pipeline/tester-report                             the pipeline's reports; a Tester run's (PIPELINE.md)
  POST   pipeline/tester-rule | pipeline/tester-fix                           a running Tester run's own changes: a rule, a fix build (PIPELINE.md 2c)
  POST   pipeline/tester-log ; GET tester-runs                                the record of every Tester run (PIPELINE.md 2d)
  POST   pipeline/pause | pipeline/resume                                     the brake (cap: contract.json → pipelineControl)
  POST   tester-agent                                                         who runs Tester runs (agent, model; empty = default Opus)
  GET    rules | rules/brief                                                  the rules table; what a build reads
  POST   rule-add | rule-edit | rule-on | rule-scope | rule-move | rule-remove | rule-undo | rules-seed   the rules
  POST   say                                                                  one spoken sentence → the change it means

Capabilities: build-studio@1 (the queue and reports, for the pipeline's adapter) and plans@1 ("put it in a plan for
later": a new planned plan). The pipeline itself is build-pipeline@1 (pipeline.py), provided by the pipeline plugin;
with none switched on queued builds wait.
"""
from __future__ import annotations

import json
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import plugin_services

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
            "next": M.allowed_studio(s), "editable": s in M.EDITABLE, "stepsDone": sum(1 for x in it["steps"] if x["done"])}


def _write(fn, request_by: str, say: str = "") -> dict:
    """Run one change on the live store under the lock; a refusal writes nothing."""
    try:
        with get().change() as doc:
            out = fn(doc)
    except M.Refused as e:
        raise _fail(e) from None
    if isinstance(out, dict) and "item" in out and isinstance(out["item"], dict) and out["item"].get("kind") == "plan":
        out["item"] = _view(out["item"])
    if isinstance(out, dict) and isinstance(out.get("rule"), dict) and isinstance(out.get("doc"), dict):
        d = out.pop("doc")
        out["rule"] = R.view(d, out["rule"]) if any(x["id"] == out["rule"]["id"] for x in d["rules"]) else out["rule"]
    return {"ok": True, **(out or {}), **({"say": say} if say and "say" not in (out or {}) else {})}


def _state() -> dict:
    doc = get().load()
    q = [it["id"] for it in M.queue(doc)]
    return {"ok": True, "rev": doc["rev"], "items": [_view(it) for it in doc["items"]], "queue": q, "tester": [it["id"] for it in M.tester_lane(doc)], "counts": counts(doc),
            "undo": len(doc["undo"]), "undoLabel": (doc["undo"][-1]["item"].get("title", "") if doc["undo"] else ""), "pipeline": P.status(),
            "control": M.control(doc), **_rules_part(doc)}


def _rules_part(doc: dict) -> dict:
    return {"rules": [R.view(doc, r) for r in doc["rules"]], "ruleUndo": len(doc["ruleUndo"]),
            "ruleUndoLabel": (doc["ruleUndo"][-1]["rule"].get("title", "") if doc["ruleUndo"] else ""), "ruleScopes": R.SCOPES}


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


@router.get("/tester")
def tester() -> dict[str, Any]:
    """The Tester lane in the order builds were sent there: apart from the live queue, so the live pipeline never takes
    them (pipeline/next and build-studio@1.next read only the queue). Send one to queued when it should build for real."""
    doc = get().load()
    return {"ok": True, "tester": [_view(it) for it in M.tester_lane(doc)], "slots": M.tester_slots(doc), "agent": M.tester_agent(doc)}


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


@router.get("/pipeline/next")
def pipeline_next(limit: int = 1) -> dict[str, Any]:
    """The head of the queue, what a pipeline takes next (emergency sends first), each build with the rules it must
    follow (`rules`, and every step's `brief`)."""
    doc = get().load()
    c = M.control(doc)
    return {"ok": True, "control": c, "next": [P.for_pipeline(_view(it), doc) for it in M.queue(doc)[:min(max(1, min(limit, 50)), c["room"])]]}


@router.get("/pipeline/running")
def pipeline_running() -> dict[str, Any]:
    """The builds already in the pipeline (splitting … landing) as build-studio@1.running() hands them out (rules, step
    briefs, step statuses and results), each with its parallel `groups`, plus the brake. What the pipeline's driver on
    the host reads instead of the in-process capability."""
    doc = get().load()
    out = [{**P.for_pipeline(_view(it), doc), "groups": M.parallel_groups(it["steps"])} for it in doc["items"] if it["status"] in M.IN_PIPELINE]
    return {"ok": True, "control": M.control(doc), "running": out}


@router.get("/pipeline/tester")
def pipeline_tester(limit: int = 0) -> dict[str, Any]:
    """The Tester lane as a Tester run on another host reads it (build-studio@1.tester() / tester_next(n) over REST):
    `lane` = every lane build in the order sent, with rules, step briefs and `groups`; `next` = what may start now (lane
    builds with no run going, at most `limit` and the lane's own free slots); `slots` = the lane's own {cap, active, room}.
    Never a queued build: the live queue is pipeline/next."""
    doc = get().load()
    lane = [{**P.for_pipeline(_view(it), doc), "groups": M.parallel_groups(it["steps"])} for it in M.tester_lane(doc)]
    nxt = [P.for_pipeline(_view(it), doc) for it in M.tester_next(doc, min(max(0, limit), 50))]
    return {"ok": True, "slots": M.tester_slots(doc), "agent": M.tester_agent(doc), "lane": lane, "next": nxt}


@router.get("/pipeline/groups")
def pipeline_groups(id: str = "") -> dict[str, Any]:
    """One build's steps in parallel groups (steps that share a file never share a group, order kept): ?id=<build>."""
    try:
        return {"ok": True, "id": id, "groups": M.parallel_groups(M.find(get().load(), id)["steps"])}
    except M.Refused as e:
        raise _fail(e) from None


@router.post("/pipeline/pause")
async def pipeline_pause(request: Request) -> dict[str, Any]:
    """Pause the pipeline: {why?}. No new build starts (pipeline/next hands out nothing, a starting report is refused);
    builds already started keep reporting."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"control": M.set_paused(d, True, by=by, why=b.get("why") or "")}, by, "The pipeline is paused: nothing new starts.")


@router.post("/pipeline/resume")
async def pipeline_resume(request: Request) -> dict[str, Any]:
    """Resume the pipeline: queued builds may start again, up to the cap (contract.json → pipelineControl.cap)."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"control": M.set_paused(d, False, by=by, why=b.get("why") or "")}, by, "The pipeline is running again.")


@router.post("/tester-agent")
async def tester_agent(request: Request) -> dict[str, Any]:
    """Assign an agent to the Tester: {agent?, model?}. `agent` = a crew agent's name or id (empty = none assigned yet),
    `model` = fable | opus (empty = contract.json → pipelineControl.testerModel, opus). Tester runs read it from
    GET tester / pipeline/tester → `agent`."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"agent": M.set_tester_agent(d, b.get("agent") or "", b.get("model") or "", by=by)}, by, "Tester agent saved.")


# ── plans ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/add")
async def add(request: Request) -> dict[str, Any]:
    """A new plan (always planned): {title, notes?, priority?, model?, tags?, scopes? (ui, server, data…: which rules it reads), index? (default the top), steps? [titles]}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.add_plan(d, b.get("title"), b.get("notes") or "", priority=b.get("priority") or "", model=b.get("model") or "",
                                                 tags=b.get("tags"), index=b.get("index"), steps=b.get("steps"), by=by, scopes=b.get("scopes"))}, by, "Plan added.")


@router.post("/edit")
async def edit(request: Request) -> dict[str, Any]:
    """Change a plan: {id, patch: {title?, notes?, priority?, model?, tags?, scopes?}}."""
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


# ── status ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _send(d: dict, ref: Any, to: str, emergency: bool, by: str) -> dict:
    frm = M.find(d, ref)["status"]
    it = M.send(d, ref, to, emergency=emergency, by=by)
    if to == "queued":
        P.hand_over(it, "accept", d)
    elif frm == "queued":  # out of the live queue (to pending or the Tester lane): the adapter hears it was recalled
        P.hand_over(it, "recall")
    return it


def _sent_say(to: str, em: bool) -> str:
    if em:
        return "Queued at the front as an emergency."
    if to == "tester":
        return "Sent to the Tester lane: the live pipeline won't take it."
    return f"Sent to {to}." + (f" {P.WAITING}." if to == "queued" and not P.status().get("built") else "")


@router.post("/send")
async def send(request: Request) -> dict[str, Any]:
    """Send a plan on: {id, to: pending | queued | tester, emergency? (queued at the front)}. planned → pending | queued |
    tester, pending → queued | tester, queued ↔ tester. `tester` = the Tester lane, apart from the live queue (the live
    pipeline never takes it)."""
    b, by = await _body(request), _by(request)
    to, em = str(b.get("to") or ""), bool(b.get("emergency"))
    return _write(lambda d: {"item": _send(d, b.get("id"), to, em, by)}, by, _sent_say(to, em))


@router.post("/recall")
async def recall(request: Request) -> dict[str, Any]:
    """Pull back anything not started: {id, to?: planned (default) | pending}; a failed build is re-planned."""
    b, by = await _body(request), _by(request)

    def run(d):
        frm = M.find(d, b.get("id"))["status"]
        it = M.recall(d, b.get("id"), str(b.get("to") or "planned"), by=by)
        if frm == "queued":
            P.hand_over(it, "recall")
        return {"item": it}
    return _write(run, by, "Recalled.")


@router.post("/queue-move")
async def queue_move(request: Request) -> dict[str, Any]:
    """One place earlier or later in the queue: {id, delta: -1 | 1}."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.nudge_queue(d, b.get("id"), int(b.get("delta") or 0))}, by)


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
                M._tester_busy(it, "archived")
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
    """Straight from the archive to pending, queued or the Tester lane: {id, to: pending | queued | tester, emergency?}. One transaction."""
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


@router.post("/pipeline/tester-report")
async def pipeline_tester_report(request: Request) -> dict[str, Any]:
    """A Tester run's report: {id, state: running | passed | failed | stopped, note?} (model.tester_report). Only a build
    in the Tester lane; `running` takes one of the lane's own slots. Never moves the build's status."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.tester_report(d, b, by)}, by)


@router.post("/pipeline/tester-rule")
async def pipeline_tester_rule(request: Request) -> dict[str, Any]:
    """A running Tester run adds, edits or removes a rule: {build, op: add | edit | remove, why, test, rule?, title?, text?,
    appliesTo?, on?, patch?} (rules.tester_change). Refused without why and test, or when that build has no run going."""
    b, by = await _body(request), _by(request)
    return _rule_write(lambda d: R.tester_change(d, b, by), by, "Rule changed by the Tester run.")


@router.post("/pipeline/tester-fix")
async def pipeline_tester_fix(request: Request) -> dict[str, Any]:
    """A running Tester run launches a fix build into the Tester lane: {build, title, steps, why, test, notes?}
    (model.tester_fix; at most contract.json → pipelineControl.testerFixCap per run)."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.tester_fix(d, b, by)}, by, "Fix build sent to the Tester lane.")


@router.post("/pipeline/tester-log")
async def pipeline_tester_log(request: Request) -> dict[str, Any]:
    """What a Tester run records about its newest run without changing its state: {id, test?, planted?, did?, logs?,
    steps? [{id, status, result?}], ci? {state, url?, note?}, cost? {usd}} (model.tester_log). Refused when the build
    never had a Tester run."""
    b, by = await _body(request), _by(request)
    return _write(lambda d: {"item": M.tester_log(d, b, by)}, by)


@router.get("/tester-runs")
def tester_runs(build: str = "", limit: int = 50) -> dict[str, Any]:
    """The record of every Tester run, newest first (one build's with ?build=<id or title>): what was tested and
    planted, what the pipeline did, status moves, logs, PR, CI, rule changes, fix builds, cost and time."""
    doc = get().load()
    try:
        runs = M.tester_run_list(doc, build, limit)
    except M.Refused as e:
        raise _fail(e) from None
    return {"ok": True, "runs": runs, "total": len(runs)}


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
    """Add Build Studio's seed rule ("Every action is a command") if it was never seeded. Idempotent: a second run adds
    nothing, and a seeded rule that was deleted stays deleted."""
    by = _by(request)
    out = _write(lambda d: {"added": [r["id"] for r in R.seed(d, by)], "rules": len(d["rules"])}, by)
    return {**out, "say": f"Seeded {len(out['added'])} rule{'' if len(out['added']) == 1 else 's'}." if out["added"] else "Already seeded; nothing added."}


# ── voice ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

SAY = [
    (r"^(?:pause|stop|hold) (?:the )?pipeline$", "pause"),
    (r"^(?:resume|restart|unpause|start) (?:the )?pipeline$", "resume"),
    (r"^(?:new|add|make|create) (?:a )?plan (?:called |named )?(?P<title>.+)$", "add"),
    (r"^add (?:a )?step (?P<step>.+?) to (?P<plan>.+)$", "step-add"),
    (r"^(?:send )?(?P<plan>.+?) (?:to the front|as (?:an )?emergency)$|^emergency (?:send )?(?P<plan2>.+)$", "emergency"),
    (r"^(?:send )?(?P<plan>.+?) to (?:the )?(?P<to>tester|testers)(?: lane)?$|^test (?P<plan2>.+)$", "tester"),
    (r"^(?:send )?(?P<plan>.+?) to (?P<to>pending|queued|the queue)$|^queue (?P<plan2>.+)$", "send"),
    (r"^recall (?P<plan>.+?)(?: to (?P<to>planned|pending))?$", "recall"),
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


@router.post("/say")
async def say(request: Request) -> dict[str, Any]:
    """One spoken sentence → the change it means: new plan X, add step Y to X, send X to pending / queued / tester, queue X, test X,
    send X as an emergency, recall X, archive X, unarchive X, rename X to Y, mark step N of X done, remove X, undo;
    new rule X, turn on / off rule X, delete rule X, undo rule; pause / resume the pipeline."""
    b, by = await _body(request), _by(request)
    text = " ".join(str(b.get("text") or "").strip().rstrip(".!?").split())
    low = text.lower()
    for pat, op in SAY:
        m = re.match(pat, low)
        if not m:
            continue
        g = {k: (text[m.start(k):m.end(k)] if m.group(k) else None) for k in m.groupdict()}
        plan = g.get("plan") or g.get("plan2")
        if op in ("pause", "resume"):
            r = _write(lambda d: {"control": M.set_paused(d, op == "pause", by=by, why="said: " + text)}, by)
            return {**r, "understood": True, "say": "The pipeline is paused: nothing new starts." if op == "pause" else "The pipeline is running again."}
        if op == "add":
            r = _write(lambda d: {"item": M.add_plan(d, g["title"], by=by)}, by)
            return {**r, "understood": True, "say": f"New plan: {r['item']['title']}."}
        if op == "step-add":
            r = _write(lambda d: dict(zip(("item", "step"), M.add_step(d, plan, g["step"]))), by)
            return {**r, "understood": True, "say": f"Added the step to {r['item']['title']}."}
        if op == "tester":
            r = _write(lambda d: {"item": _send(d, plan, "tester", False, by)}, by)
            return {**r, "understood": True, "say": f"{r['item']['title']} is in the Tester lane; the live pipeline won't take it."}
        if op in ("emergency", "send"):
            to = "queued" if op == "emergency" or (g.get("to") or "queued") != "pending" else "pending"
            r = _write(lambda d: {"item": _send(d, plan, to, op == "emergency", by)}, by)
            return {**r, "understood": True, "say": f"{r['item']['title']} is {to}{' at the front' if op == 'emergency' else ''}."}
        if op == "recall":
            r = _write(lambda d: {"item": M.recall(d, plan, (g.get("to") or "planned").lower(), by=by)}, by)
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
    return {"ok": False, "understood": False, "say": "Try: new plan X, add step Y to X, queue X, send X as an emergency, recall X, archive X, new rule X, turn off rule X."}


# ── capabilities ──────────────────────────────────────────────────────────────────────────────────────────────────────

class BuildStudioService:
    """build-studio@1: what a pipeline adapter (or any plugin) reads and reports, without naming this folder."""

    contract = "build-studio@1"

    def state(self) -> dict:
        return _state()

    def next(self, limit: int = 1) -> list[dict]:
        """The builds the pipeline may start now: none while paused, at most the cap minus the builds already in it."""
        doc = get().load()
        return [P.for_pipeline(_view(it), doc) for it in M.queue(doc)[:min(limit, M.control(doc)["room"])]]

    def tester(self) -> list[dict]:
        """The Tester lane (in the order sent), apart from the live queue: what a tester run reads. next() never hands these out."""
        doc = get().load()
        return [P.for_pipeline(_view(it), doc) for it in M.tester_lane(doc)]

    def tester_next(self, limit: int = 1) -> list[dict]:
        """What a Tester run may start now: lane builds with no run going, at most the lane's own free slots
        (contract.json → pipelineControl.testerCap). Never a queued build, and the live cap and pause don't apply."""
        doc = get().load()
        return [P.for_pipeline(_view(it), doc) for it in M.tester_next(doc, limit)]

    def tester_report(self, report: dict, by: str = "tester") -> dict:
        """A Tester run's report: {id, state: running | passed | failed | stopped, note?} (model.tester_report)."""
        return _write(lambda d: {"item": M.tester_report(d, report, by)}, by)

    def tester_rule(self, change: dict, by: str = "tester") -> dict:
        """A running Tester run's rule change: {build, op: add | edit | remove, why, test, …} (rules.tester_change)."""
        return _rule_write(lambda d: R.tester_change(d, change, by), by)

    def tester_log(self, body: dict, by: str = "tester") -> dict:
        """What a Tester run records about its newest run: {id, test?, planted?, did?, logs?, steps?, ci?, cost?} (model.tester_log)."""
        return _write(lambda d: {"item": M.tester_log(d, body, by)}, by)

    def tester_runs(self, build: str = "", limit: int = 50) -> list[dict]:
        """The Tester run records, newest first (one build's when `build` is given; model.tester_run_list)."""
        return M.tester_run_list(get().load(), build, limit)

    def tester_fix(self, fix: dict, by: str = "tester") -> dict:
        """A running Tester run's fix build, into the Tester lane: {build, title, steps, why, test} (model.tester_fix)."""
        return _write(lambda d: {"item": M.tester_fix(d, fix, by)}, by)

    def running(self) -> list[dict]:
        """The builds already in the pipeline (splitting … landing), as the pipeline takes them (for_pipeline: rules,
        step briefs, step statuses and results), so an adapter reads a running build without touching the store."""
        doc = get().load()
        return [P.for_pipeline(_view(it), doc) for it in doc["items"] if it["status"] in M.IN_PIPELINE]

    def control(self) -> dict:
        """The brake: {paused, why, by, at, cap, active, room, tester: {cap, active, room}} (the lane's own slots)."""
        return M.control(get().load())

    def rules(self, scopes: list[str] | None = None) -> list[dict]:
        """The rules a build reads (on, in order, for these scopes): the one read function, rules.rules_for."""
        return R.rules_for(get().load(), scopes)

    def report(self, report: dict, by: str = "pipeline") -> dict:
        return _write(lambda d: {"item": M.pipeline_report(d, report, by)}, by)

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return M.parallel_groups(M.find(get().load(), item_id)["steps"])


class PlansService:
    """plans@1: "put it in a plan for later" (park) is a new planned plan; list / get read Build Studio's plans."""

    contract = "plans@1"

    def list(self) -> list[dict]:
        return [{k: it.get(k) for k in ("id", "title", "status", "priority", "tags", "notes", "updatedAt")} for it in get().load()["items"]]

    def get(self, plan_id: str) -> dict | None:
        return next((p for p in self.list() if p["id"] == plan_id), None)

    def park(self, title: str, summary: str = "", category: str = "", by: str = "") -> dict:
        notes = summary + (f"\n\nCategory: {category}" if category else "")
        return _write(lambda d: {"item": M.add_plan(d, title, notes.strip(), by=by or "plans@1")}, by or "plans@1")


plugin_services.provide("build-studio@1", BuildStudioService(), FOLDER)
plugin_services.provide("plans@1", PlansService(), FOLDER)
