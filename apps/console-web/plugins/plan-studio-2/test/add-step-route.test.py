"""An add aimed at a plan makes a step row, never a comment; the fold routes answer with the saved fold state.

  python3 apps/console-web/plugins/plan-studio-2/test/add-step-route.test.py

Runs the real routes (server/__init__.py) and the real CLI (tree.mjs) against a scratch tree. control@1 `add
planner.plans` is run through the plugin that provides control@1 (found by its capability, never by folder name); that
part is skipped when no installed plugin provides it.
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
PLUGINS = PLUGIN.parent
ROOT = PLUGIN.parents[3]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))
sys.path.insert(0, str(PLUGINS))

from fastapi import HTTPException  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1


class Req:
    def __init__(self, body: dict | None = None, name: str = "Brett"):
        self.state = SimpleNamespace(axf_user=SimpleNamespace(name=name, via="token", admin=False))
        self.headers: dict[str, str] = {}
        self._body = json.dumps(body or {}).encode()

    async def body(self) -> bytes:
        return self._body


def call(fn, *a) -> tuple[int, dict | str]:
    try:
        r = fn(*a)
        return 200, asyncio.run(r) if asyncio.iscoroutine(r) else r
    except HTTPException as e:
        return e.status_code, str(e.detail)


def provider_of(cap: str) -> Path | None:
    for p in sorted(PLUGINS.iterdir()):
        try:
            if f"service:{cap}" in json.loads((p / "plugin.json").read_text()).get("provides", []):
                return p
        except (OSError, ValueError):
            continue
    return None


with tempfile.TemporaryDirectory() as d:
    tmp = Path(d)
    os.environ.update(
        AXF_BUILDS_STORE=str(tmp / "store.json"), AXF_PLAN_TREE_DIR=str(tmp / "tree"), AXF_BUILD_IDS_DIR=str(tmp / "ids"),
        AXF_BUILDS_LIVE="0", AXF_BUILD_HOOKS="off", AXF_BUILDS_EXPORT="0", AXF_DATA_DIR="off", AXF_SHIPPED="off",
        AXF_PLAN_BUILDS_TTL="0", AXF_CONTROL_DATA_DIR=str(tmp / "control"),
    )
    (tmp / "store.json").write_text(json.dumps({"builds": []}))
    ps = import_module(f"{PLUGIN.name}.server")

    plan = ps.run({"op": "add", "kind": "plan", "title": "Launch the skins"})["item"]["id"]

    def kids(ref: str) -> list[dict]:
        return ps.item(ref)["children"]

    # REST / MCP (plan-studio-2_add): aimed at the plan with only text → a step row with the text, who and what was said
    code, res = call(ps.add, Req({"parent": plan, "text": "Fix the header", "said": "add fix the header to the skins plan"}))
    check(code == 200 and res["item"]["kind"] == "step" and res.get("step") is True, f"an add aimed at a plan makes a step: {res}")
    step = res["item"]
    check(step["title"] == "Fix the header" and step["parent"] == plan, "the step's text is the row's title, under the plan")
    check(step["by"] == "Brett" and "add fix the header to the skins plan" in step["body"], "who added it and what was said stay on the step")
    check(step["title"] != "Added by Brett" and "Added by" not in step["title"], "the row text is the step, never 'Added by Brett'")

    # a note or a comment aimed at the plan is a step too (never a comment)
    for kind in ("note", "comment", "step"):
        code, res = call(ps.add, Req({"kind": kind, "parent": plan, "title": f"From a {kind}"}))
        check(code == 200 and res["item"]["kind"] == "step" and res["item"]["title"] == f"From a {kind}", f"kind {kind} aimed at a plan is a step row")
    code, res = call(ps.add, Req({"plan": "Launch the skins", "text": "Named by words"}))
    check(code == 200 and res["item"]["kind"] == "step" and res["item"]["parent"] == plan, "the plan may be named by words in its title")
    rows = kids(plan)
    check(len(rows) == 5 and all(r["kind"] == "step" for r in rows), f"the plan has five step rows and no comments: {[r['kind'] for r in rows]}")
    check(ps.item(plan)["item"]["progress"]["total"] >= 5, "the steps count in the plan's progress")

    # an explicit other kind is left as asked; an add not aimed at a plan is unchanged
    code, res = call(ps.add, Req({"kind": "section", "parent": plan, "title": "Later"}))
    check(code == 200 and res["item"]["kind"] == "section", "an explicit section under a plan stays a section")
    code, res = call(ps.add, Req({"kind": "note", "parent": res["item"]["id"], "title": "A real note"}))
    check(code == 200 and res["item"]["kind"] == "note", "a note under a section stays a note")

    # plan-tree@1 add (what other plugins' server parts and MCP sessions call)
    res = ps.PlanTreeService().add("", "Through the service", parent=plan, by="Claude", said="put through the service on the skins plan")
    check(res.get("ok") and res["item"]["kind"] == "step" and res["item"]["by"] == "Claude" and "put through the service" in res["item"]["body"], f"plan-tree@1 add aimed at a plan is a step: {res}")

    # control@1 add planner.plans aimed at the plan (category names it) → a step row, not a new plan and not a comment
    ctl = provider_of("control@1")
    if ctl is not None and (ctl / "control.mjs").exists():
        before = len([i for i in ps.state()["items"] if i["kind"] == "plan"])
        cmd = {"command": {"$axf": "control@1", "op": "add", "target": "planner.plans", "value": {"title": "Wire the voice add", "category": plan}, "by": "Claude"}}
        p = subprocess.run(["node", str(ctl / "control.mjs"), "run"], input=json.dumps(cmd), cwd=ROOT, capture_output=True, text=True, timeout=60)
        out = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
        check(out.get("ok") is not False and p.returncode == 0, f"control@1 add planner.plans answers ok: {p.stdout[-400:]} {p.stderr[-400:]}")
        made = next((r for r in kids(plan) if r["title"] == "Wire the voice add"), None)
        check(made is not None and made["kind"] == "step" and made["by"] == "Claude", f"control@1 add aimed at a plan makes a step row: {made}")
        check(len([i for i in ps.state()["items"] if i["kind"] == "plan"]) == before, "and no new plan")
        check(not any(r["kind"] == "note" for r in kids(plan)), "and no comment")

    # fold routes: per plan and Collapse all, each answering with the saved fold state
    other = ps.run({"op": "add", "kind": "plan", "title": "Second plan"})["item"]["id"]
    ps.run({"op": "add", "kind": "step", "title": "One step", "parent": other})
    code, res = call(ps.collapse_all, Req({}))
    check(code == 200 and res["ok"] and {p["id"] for p in res["plans"] if p["collapsed"]} >= {plan, other}, f"Collapse all folds every plan and says so: {res.get('plans')}")
    check(res["folded"] == len(res["plans"]) and res["open"] == 0, "the answer counts the folded and open plans")
    code, res = call(ps.fold, Req({"id": plan, "collapsed": False}))
    check(code == 200 and next(p for p in res["plans"] if p["id"] == plan)["collapsed"] is False, "one plan unfolds")
    check(next(p for p in ps.folds()["plans"] if p["id"] == other)["collapsed"] is True, "the other stays folded, saved")
    code, res = call(ps.fold, Req({"id": "Launch the skins"}))
    check(code == 200 and next(p for p in res["plans"] if p["id"] == plan)["collapsed"] is True, "fold by words folds it again")
    code, res = call(ps.collapse, Req({"all": True, "collapsed": False}))
    check(code == 200 and res["open"] == len(res["plans"]), "collapse {all, collapsed: false} expands everything")
    code, why = call(ps.fold, Req({}))
    check(code == 400, "fold without a plan is refused (400)")
    saved = json.loads((tmp / "tree/tree.json").read_text())["items"]
    check(all(i.get("collapsed") is False for i in saved if i["id"] in (plan, other)), "the fold state is what the tree saved")

print(f"plan-studio-2 add-step route: {n} checks passed")
