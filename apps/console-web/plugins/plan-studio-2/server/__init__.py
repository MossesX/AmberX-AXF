"""Plan Studio 2.0 (server part). Mounted at /api/plugins/plan-studio-2/ (console token on every route, 404 while off,
never on the console MCP directly: plugin-commands@1 exposes every route below as an MCP tool, a REST command and an
`axf plan-studio-2 <command>` CLI call). Every read and write goes through the plugin's CLI (tree.mjs api), so the console
page, the CLI, claude.ai sessions and AmberX share one set of rules (web/tree-core.mjs).

  GET    state            the whole tree + trash + progress + the allowed values
  GET    tree             nested rows (id = one branch)
  GET    item/{id}        one item (id or words) with path, children, ancestors
  GET    find             q, kind, under, limit → hits (each with the focus that opens it)
  GET    export           format=md|json, id = one branch
  POST   add | rename | edit | move | nudge | indent | outdent | duplicate | undo | link | unlink | collapse | import | build | say
  POST   emergency        send an item as an EMERGENCY build: Brett's own signed-in console only (403 for the console
                          token, MCP, voice and sessions)
  POST   orchestrate      one orchestrator action on a sent plan or one of its steps: {id, action}. The build is found
                          here and the tap goes to the orchestrator (capability axf.build-dispatch@1), which decides
  GET    plans/{id}/build the build a plan was sent as, read live from the builds store on every call: the build's
                          number, pipeline view (state, label, status line, waiting reason, merge line), who split it,
                          a clash and its options, and the steps (unique id, split mark, triage model, status)
  GET    history/{id}     the planning steps a send replaced (kept on the item)
  POST   restore-steps | sync
  DELETE item/{id}        to the trash (undo brings it back)
  DELETE all              everything gone, the trash too (confirm)

Sent plans: `state`, `tree`, `item` and `find` lay the builds store over the tree on every read (tree.mjs, web/live-core.mjs):
a sent plan is locked (a change answers 409) and lists the steps the orchestrator filed, each with its live state.

Capability plan-tree@1: other plugins' server parts read and add items through plugin_services.get("plan-tree@1").
Capability plans@1 (list / get / park): the tree's `plan` items as plans, for plugins that only need "the plans"
(the orchestrator's priority rows, "put it in a plan for later"); control@1 planner.plans uses plans.mjs directly.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import plugin_services

router = APIRouter()
FOLDER = "plan-studio-2"
CLI = Path(__file__).resolve().parent.parent / "tree.mjs"
ROOT = CLI.parents[4]
MAX_BODY = 1024 * 1024


APPROVER_KEYS = ("AXF_APPROVER", "AXF_APPROVER_VIA")
AGENT_HEADERS = ("x-axhub-session", "x-axhub-source")


def brett_click(request: Request) -> str:
    """The signed-in hub admin's name when this request is Brett's own click in the console, else ''."""
    c = getattr(request.state, "axf_user", None)
    if c is None or getattr(c, "via", "token") != "session" or not getattr(c, "admin", False):
        return ""
    for h in AGENT_HEADERS:
        v = (request.headers.get(h) or "").strip()
        if v and v != "console":
            return ""
    return str(getattr(c, "name", "") or "")[:120]


def run(req: dict[str, Any], timeout: int = 60, approver: str = "") -> dict[str, Any]:
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}  # never inherited: only Brett's click sets them
    if approver:
        env.update(AXF_APPROVER=approver, AXF_APPROVER_VIA="console")
    try:
        proc = subprocess.run(["node", str(CLI), "api"], input=json.dumps(req), cwd=ROOT, capture_output=True, text=True, timeout=timeout, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "error": f"Plan Studio 2.0 could not run: {str(e)[:200]}"}
    lines = proc.stdout.strip().splitlines()
    try:
        return json.loads(lines[-1]) if lines else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}


def _by(request: Request) -> str:
    user = getattr(request.state, "axf_user", None)
    return str(getattr(user, "name", "") or "console")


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


def _answer(r: dict[str, Any]) -> dict[str, Any]:
    if r.get("ok") or r.get("understood") is False:
        return r
    code = str(r.get("code") or "")
    raise HTTPException(404 if code == "not_found" else 409 if code in ("confirm", "locked") else 403 if code == "forbidden" else 400, str(r.get("error") or "Plan Studio 2.0 refused"))


def _write(op: str, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    return _answer(run({**body, "op": op, "by": _by(request)}))


@router.get("/state")
def state() -> dict[str, Any]:
    """The whole tree: items, trash, progress and the allowed kinds, statuses, priorities, models and link types."""
    return _answer(run({"op": "state"}))


@router.get("/tree")
def tree(id: str = "") -> dict[str, Any]:
    """Nested rows; `id` (an item id or words in its title) limits it to one branch."""
    return _answer(run({"op": "tree", "id": id}))


@router.get("/item/{id}")
def item(id: str) -> dict[str, Any]:
    """One item by id or by words in its title, with its path, children and ancestors."""
    return _answer(run({"op": "get", "id": id}))


@router.get("/find")
def find(q: str = "", kind: str = "", under: str = "", limit: int = 20) -> dict[str, Any]:
    """Words → matching items, best first. Each hit's `focus` (plan-studio-2.focus:<id>) opens it in the console."""
    return _answer(run({"op": "find", "q": q, "kind": kind, "under": under, "limit": max(1, min(limit, 200))}))


@router.get("/rows")
def rows(status: str = "plan") -> dict[str, Any]:
    """The plans as rows of the one table (build-item@1): each with its row status. `status=plan` (default) = the plans
    not sent yet; pending / queued / building / built / landed = sent, the same row further along; empty = all."""
    if len(status) > 20:
        raise HTTPException(400, "bad status")
    return _answer(run({"op": "rows", "status": status}))


@router.get("/export")
def export(format: str = "md", id: str = "") -> dict[str, Any]:
    """The tree (or one branch) as Markdown or as a plan-tree-export@1 JSON."""
    return _answer(run({"op": "export", "format": "json" if format == "json" else "md", "id": id}))


STEP_INTO_PLAN = ("", "step", "note", "comment", "task")  # what an add aimed at a plan makes a step of (never a comment)


def said_note(said: str, title: str) -> str:
    """What was said, kept on the step's notes when it is more than the step's own text."""
    said = " ".join(str(said or "").split())[:2000]
    return f'Said: "{said}"' if said and said.lower() != " ".join(str(title or "").split()).lower() else ""


def shape_add(body: dict[str, Any], by: str = "") -> dict[str, Any]:
    """An add aimed at an existing plan becomes a real step row under it (the tree's add-step command), with the text
    as its title; `said` and who added it stay on the step (its notes and `by`). Anything else is left as asked.
    `text` is taken for `title` (what voice and Claude send); `parent` may be `in` or `plan`."""
    out = dict(body)
    if not str(out.get("title") or "").strip() and str(out.get("text") or "").strip():
        out["title"] = str(out["text"]).strip()
    parent = out.get("parent") or out.get("in") or out.get("plan")
    kind = str(out.get("kind") or "").strip().lower()
    out.pop("plan", None)
    out.pop("text", None)
    said = str(out.pop("said", "") or "")
    if not parent or kind not in STEP_INTO_PLAN:
        return out
    got = run({"op": "get", "id": str(parent)})
    item = got.get("item") or {}
    if not got.get("ok") or item.get("kind") != "plan":
        if kind in ("comment", "task"):
            out["kind"] = "note" if kind == "comment" else "step"
        return out
    out.update(kind="step", parent=item["id"])
    out.pop("in", None)
    note = said_note(said, str(out.get("title") or ""))
    if note and not str(out.get("body") or "").strip():
        out["body"] = note
    if by and not out.get("by"):
        out["by"] = by
    return out


@router.post("/add")
async def add(request: Request) -> dict[str, Any]:
    """Add a plan, section, step, note, list or list item inside `parent` (empty = top level) at `index`. Aimed at a
    plan (no kind, or step / note / comment / task), it adds a real step row under that plan: {parent, text|title, said}."""
    body = shape_add(await _body(request))
    r = _write("add", request, body)
    if body.get("kind") == "step":
        r["step"] = True
    return r


@router.post("/rename")
async def rename(request: Request) -> dict[str, Any]:
    """Rename an item: {id, title}."""
    return _write("rename", request, await _body(request))


@router.post("/edit")
async def edit(request: Request) -> dict[str, Any]:
    """Edit an item: {id, patch: {title, body, status, done, priority, tags, model, minutes, kind, collapsed}}."""
    return _write("edit", request, await _body(request))


@router.post("/move")
async def move(request: Request) -> dict[str, Any]:
    """Move an item and everything under it: {id, parent (empty = top level), index}."""
    return _write("move", request, await _body(request))


@router.post("/nudge")
async def nudge(request: Request) -> dict[str, Any]:
    """Move an item one place up (delta -1) or down (delta 1) among its siblings."""
    return _write("nudge", request, await _body(request))


@router.post("/indent")
async def indent(request: Request) -> dict[str, Any]:
    """Indent an item into the sibling above it."""
    return _write("indent", request, await _body(request))


@router.post("/outdent")
async def outdent(request: Request) -> dict[str, Any]:
    """Outdent an item to after its parent."""
    return _write("outdent", request, await _body(request))


@router.post("/duplicate")
async def duplicate(request: Request) -> dict[str, Any]:
    """Duplicate an item and everything under it, right after it."""
    return _write("duplicate", request, await _body(request))


@router.delete("/item/{id}")
async def delete_item(id: str, request: Request) -> dict[str, Any]:
    """Delete an item to the trash (with everything under it); undo brings it back where it was."""
    return _write("delete", request, {"id": id})


@router.post("/undo")
async def undo(request: Request) -> dict[str, Any]:
    """Undo the newest delete, or one by {trashId}."""
    return _write("undo", request, await _body(request))


@router.post("/link")
async def link(request: Request) -> dict[str, Any]:
    """Link an item to a to-do, build, note, Shipped feature, another plan item or a URL: {id, type, ref, label}."""
    return _write("link", request, await _body(request))


@router.post("/unlink")
async def unlink(request: Request) -> dict[str, Any]:
    """Remove a link: {id, type, ref}."""
    return _write("unlink", request, await _body(request))


def fold_state() -> dict[str, Any]:
    """The saved fold state of every plan, read back after the change: {folded, open, plans: [{id, title, collapsed,
    sent, landed}]}. Sent and landed plans are included (their build panel folds with the row)."""
    items = run({"op": "state"}).get("items") or []
    plans = []
    for i in items:
        if i.get("kind") != "plan" or i.get("origin"):
            continue
        live = i.get("live") or {}
        plans.append({"id": i.get("id"), "title": i.get("title"), "collapsed": bool(i.get("collapsed")),
                      "sent": bool(live.get("build")), "landed": live.get("state") == "landed" or bool(live.get("landed"))})
    folded = sum(1 for p in plans if p["collapsed"])
    return {"folded": folded, "open": len(plans) - folded, "plans": plans}


def _fold(request: Request, body: dict[str, Any]) -> dict[str, Any]:
    req = {"collapsed": body.get("collapsed") is not False}
    if body.get("all") is True:
        req["all"] = True
    else:
        ref = str(body.get("id") or body.get("plan") or "").strip()
        if not ref:
            raise HTTPException(400, "name the plan (`id`) or fold everything (`all: true`)")
        req["id"] = ref
    r = _write("collapse", request, req)
    return {**r, **fold_state()}


@router.post("/collapse")
async def collapse(request: Request) -> dict[str, Any]:
    """Collapse or expand one item ({id}) or everything ({all: true}); {collapsed: false} expands. Sent and landed
    plans fold too. Answers with the saved fold state of every plan."""
    return _fold(request, await _body(request))


@router.post("/collapse-all")
async def collapse_all(request: Request) -> dict[str, Any]:
    """Collapse all: every plan folds to one line, sent and landed plans and their build panels included, and the fold
    is saved. {collapsed: false} expands everything. Answers with the saved fold state of every plan."""
    body = await _body(request)
    return _fold(request, {"all": True, "collapsed": body.get("collapsed")})


@router.post("/fold")
async def fold(request: Request) -> dict[str, Any]:
    """Fold or unfold one plan: {id, collapsed} (collapsed defaults to true). Sent and landed plans fold too, their
    build panel with them. Answers with the saved fold state of every plan."""
    body = await _body(request)
    return _fold(request, {"id": body.get("id") or body.get("plan"), "collapsed": body.get("collapsed")})


@router.get("/folds")
def folds() -> dict[str, Any]:
    """The saved fold state of every plan: {folded, open, plans: [{id, title, collapsed, sent, landed}]}."""
    return {"ok": True, **fold_state()}


@router.post("/import")
async def import_items(request: Request) -> dict[str, Any]:
    """Import a plan-tree-export@1 (or a list of items) under {parent}; every id is made new."""
    return _write("import", request, await _body(request))


@router.post("/build")
async def build(request: Request) -> dict[str, Any]:
    """Send an item to the build orchestrator: {id, profile, buildId, preview, said}. Its open steps become the build's."""
    body = await _body(request)
    body.pop("emergency", None)  # an emergency build goes through POST /emergency (Brett's signed-in console only)
    return _write("build", request, body)


@router.post("/emergency")
async def emergency(request: Request) -> dict[str, Any]:
    """Send an item as an EMERGENCY build: {id, profile, buildId, said}. Brett only, from his own signed-in console
    session (403 for the console token, MCP, voice and sessions). Like Send to the orchestrator, and the build is tagged
    emergency: it skips the line, builds in the 2 emergency slots and lands first."""
    who = brett_click(request)
    if not who:
        raise HTTPException(403, "Only Brett sends a build to emergency, from his own signed-in console. The console token, MCP, voice and sessions cannot.")
    body = await _body(request)
    body.pop("preview", None)
    return _answer(run({**body, "op": "build", "emergency": True, "by": who}, approver=who))


ORCH_ACTIONS = ("queue", "hold", "release", "retry", "rebuild", "run-ci", "land", "cancel")
CLASH_ACTIONS = ("run-all", "defer")  # a clash answered by hand (it never blocks: the pipeline answers run-all itself); the orchestrator decides each
DISPATCH_CAP = "axf.build-dispatch@1"


@router.post("/orchestrate")
async def orchestrate(request: Request) -> dict[str, Any]:
    """One orchestrator action on a sent plan or on one of its steps: {id, action, why}. `id` is a row of the tree (the
    sent plan, anything inside it, or a step the orchestrator filed); action is queue, hold, release, retry, rebuild,
    run-ci, land or cancel, or an answer to a clash (run-all, defer). The build is looked up here and the action is handed to the orchestrator, which decides
    whether it fits where the build is; a refusal comes back with its reason. Nothing is decided in the console."""
    body = await _body(request)
    action = str(body.get("action") or "")
    if action not in ORCH_ACTIONS + CLASH_ACTIONS:
        raise HTTPException(400, f"action is one of {', '.join(ORCH_ACTIONS + CLASH_ACTIONS)}")
    target = _answer(run({"op": "target", "id": str(body.get("id") or "")}))
    svc = plugin_services.get(DISPATCH_CAP)
    if svc is None or not hasattr(svc, "act"):
        raise HTTPException(503, "The build orchestrator is switched off or not installed: its actions are not available.")
    res = svc.act(str(target.get("build") or ""), action, by=_by(request), why=str(body.get("why") or "")[:300], step=str(target.get("step") or ""))
    run({"op": "sync", "fresh": True, "by": _by(request)})  # read the build again: a cancel gives the planning steps back at once
    return {"ok": True, "build": target.get("build"), "step": target.get("step"), "action": action, "status": res.get("status"),
            "label": res.get("label"), "held": res.get("held"), "say": res.get("say") or "Done."}


@router.get("/plans/{plan_id}/build")
def plan_build(plan_id: str) -> dict[str, Any]:
    """The build a plan was sent as, read live from the builds store on every call (nothing of it is kept in the plan
    tree): {plan, build: {id, number, title, status, pipelineView, split, clash, pr}, steps: [{id, uid, title, model,
    modelBy, splitBy, status, label, minutes}]}. `pipelineView` is null while the store works none out (the raw status
    is the state then); `build` is null for a plan that was not sent."""
    return _answer(run({"op": "plan-build", "id": plan_id}))


@router.get("/fix-prs/{plan_id}")
def plan_fix_prs(plan_id: str) -> dict[str, Any]:
    """The fix PRs of the build a plan was sent as (fix-prs@1; fix-pr@1: its CI was red, so the fix goes out as its own
    PR off main and the build lands on top): {plan, build, state, label, count, needsLook, fixPrs: [{attempt, build, pr,
    branch, state, label, url, target}], say}. `target` is the orchestrator's deep link row:<build>/fix-pr:<n>. Read
    live from the builds store; a plan that was not sent, or whose CI was never red, answers an empty list."""
    return _answer(run({"op": "fix-prs", "id": plan_id}))


@router.get("/history/{id}")
def history(id: str) -> dict[str, Any]:
    """The planning steps a send replaced, kept on the item: one entry per build, with the steps as they were."""
    return _answer(run({"op": "history", "id": id}))


@router.post("/restore-steps")
async def restore_steps(request: Request) -> dict[str, Any]:
    """Bring replaced planning steps back into an item: {id, entry} (the newest entry when none is given). Refused
    while the item is locked by a sent build."""
    return _write("restore-steps", request, await _body(request))


@router.post("/sync")
async def sync(request: Request) -> dict[str, Any]:
    """Bring the tree in line with the builds store now (every read does this by itself)."""
    return _write("sync", request, await _body(request))


@router.post("/shipped")
async def shipped(request: Request) -> dict[str, Any]:
    """A shipped-manifest@1 for a plan that was sent to build: {build} (the build's manifest file), or {manifest}
    (given), and optionally {id} (the plan item). Validated with the shared validator: a valid one is stored on the
    plan, an invalid one is refused (400 with the field errors) and flags the plan. A build no plan sent is a 404."""
    return _write("shipped", request, await _body(request))


@router.get("/shipped/{id}")
def shipped_get(id: str) -> dict[str, Any]:
    """The shipped manifest a plan carries (an item id, words in its title, or the build it was sent as), its summary
    and the flag of a refused one."""
    return _answer(run({"op": "shipped-get", "id": id}))


@router.get("/shipped-log")
def shipped_log(n: int = 50) -> dict[str, Any]:
    """The last n shipped-manifest receipts: build, plan, id, rev, ok or refused with the reason."""
    return _answer(run({"op": "shipped-log", "n": max(1, min(n, 500))}))


@router.get("/check-shipped")
def check_shipped() -> dict[str, Any]:
    """Every sent build that shipped has its valid manifest on its plan, at the shipped rev: {ok, checked, problems}."""
    r = run({"op": "check-shipped", "fresh": True})
    if "problems" in r:
        return r
    return _answer(r)


@router.post("/say")
async def say(request: Request) -> dict[str, Any]:
    """One spoken plan command ({text}) → the change it means, with what to say back (AmberX voice, the page's mic)."""
    return _write("say", request, await _body(request))


@router.delete("/all")
async def clear_all(request: Request) -> dict[str, Any]:
    """Everything gone, the trash too: the store starts empty again."""
    return _write("clear", request, {"confirm": True})


class PlanTreeService:
    """plan-tree@1: other plugins' server parts read and add items without naming this folder."""

    contract = "plan-tree@1"

    def state(self) -> dict[str, Any]:
        return run({"op": "state"})

    def find(self, q: str, kind: str = "", limit: int = 20) -> list[dict[str, Any]]:
        return run({"op": "find", "q": q, "kind": kind, "limit": limit}).get("hits", [])

    def add(self, kind: str, title: str, parent: str = "", body: str = "", by: str = "", said: str = "") -> dict[str, Any]:
        """Aimed at a plan (kind empty, step, note or comment), the add is a step row under it (shape_add)."""
        req = shape_add({"kind": kind, "title": title, "parent": parent or None, "body": body, "said": said}, by)
        return run({**req, "op": "add", "by": by, "via": "mcp"})

    def link(self, item: str, type: str, ref: str, label: str = "") -> dict[str, Any]:
        return run({"op": "link", "id": item, "type": type, "ref": ref, "label": label})

    def say(self, text: str, by: str = "") -> dict[str, Any]:
        return run({"op": "say", "text": text, "by": by})


plugin_services.provide("plan-tree@1", PlanTreeService(), FOLDER)


def _as_plan(item: dict[str, Any]) -> dict[str, Any]:
    build = next((link for link in item.get("links") or [] if link.get("type") == "build"), None)
    out = {k: item.get(k) for k in ("id", "title", "status", "priority", "tags", "body", "updatedAt")}
    if build:
        out["build"] = {"id": str(build.get("ref") or "").split(":", 1)[-1]}
    live = item.get("live") or {}
    if live.get("build"):  # a sent plan: the state view already carries its build's status (never the plan's old one)
        out["build"] = {"id": live["build"], "number": live.get("number") or "", "status": live.get("status") or "", "label": live.get("label") or ""}
        out["steps"] = live.get("steps") or {}
    return out


class PlansService:
    """plans@1: the tree's plans (items of kind `plan`), without naming this folder."""

    contract = "plans@1"

    def list(self) -> list[dict[str, Any]]:
        return [_as_plan(i) for i in run({"op": "state"}).get("items", []) if i.get("kind") == "plan"]

    def get(self, plan_id: str) -> dict[str, Any] | None:
        return next((p for p in self.list() if p["id"] == plan_id), None)

    def park(self, title: str, summary: str = "", category: str = "", by: str = "") -> dict[str, Any]:
        """"Put it in a plan for later": a parked top-level plan (or inside the item `category` names), never a build."""
        return run({"op": "add", "kind": "plan", "title": title, "body": summary, "status": "parked", "parent": category or None, "by": by, "via": "mcp"})


plugin_services.provide("plans@1", PlansService(), FOLDER)
