"""The splitter picks the model of every step (Dec 29 2026).

    run(SP, PV, check, tmp)   SP = the splitter module, PV = the pipeline module (split_next, work_out_queued), check(ok, name)

Fails when:
- the model pass is not asked for a step that has no model yet, or is asked when every step's model was set by hand
- Fable's pick and its one line why are not on the step (`modelBy: splitter`), or a pick is taken that is not Fable or Opus
- a model set by hand on a step or on the whole plan does not win, or the splitter is not told to keep it
- a step the splitter could not answer for is not left to the word lists (`modelBy: words`), or the log does not say so
- a pick made before the build was taken is asked for again at the take
- in a design, a build step doing the work of a planning step with a model set by hand does not keep it (Fable when two
  differ), a step with no model or no why is not refused, or a design step read again by `split` loses who picked
- the host does not tell Build Studio the pick (`splitModel`, `splitModelWhy`), or tells one for a step set by hand
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

PL = "apps/devconsole/plugins/deals/"


def scratch(tmp: Path) -> Path:
    r = tmp / "models-repo"
    for p in ("plugin.json", "model.ts", "index.ts", "screen.ts", "model.test.ts"):
        (r / PL / p).parent.mkdir(parents=True, exist_ok=True)
        (r / PL / p).write_text(json.dumps({"label": "Deals Desk"}) if p == "plugin.json" else "x\n")   # axf-data: not data (a test's scratch repo)
    return r


def answers(rows: list[dict[str, Any]], asked: list[str]) -> Callable[[str, Path], tuple[str, str]]:
    def asker(prompt: str, _r: Path) -> tuple[str, str]:
        asked.append(prompt)
        return json.dumps({"steps": rows}), ""
    return asker


def run(SP: Any, PV: Any, check: Callable[..., None], tmp: Path) -> None:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1200]}")
        check(bool(ok), name)

    R = scratch(tmp)
    who = lambda res: [(x["model"], x["modelBy"]) for x in res["steps"]]  # noqa: E731

    # 1. files named by a person, no model anywhere: the pass is asked for the models alone, and its picks are on the steps
    plan = {"id": "p-m", "title": "Deals Desk", "steps": [
        {"id": "a", "title": "Change the schema of deals", "files": [f"{PL}model.ts"]},
        {"id": "b", "title": "Add the export button", "files": [f"{PL}screen.ts"]},
        {"id": "c", "title": "Write the tests", "files": [f"{PL}model.test.ts"]}]}
    asked: list[str] = []
    r1 = SP.split(plan, R, asker=answers([
        {"files": [], "dependsOn": [], "model": "Fable", "modelWhy": "a schema change\nother apps read"},
        {"files": [], "dependsOn": [], "model": "opus", "modelWhy": "a button on the framework's controls"},
        {"files": [], "dependsOn": [], "model": "Sonnet", "modelWhy": "small"}], asked))
    ck(len(asked) == 1 and "Never Sonnet or Haiku" in asked[0] and '"modelWhy"' in asked[0] and "Fable ONLY for" in asked[0],
       "models: the model pass is asked for a step with no model yet (its files named by a person or not), with the rule and the guide", asked[:1])
    ck(who(r1) == [("fable", "splitter"), ("opus", "splitter"), ("", "words")] and r1["steps"][0]["modelWhy"] == "a schema change other apps read"
       and [x["files"] for x in r1["steps"]] == [[f"{PL}model.ts"], [f"{PL}screen.ts"], [f"{PL}model.test.ts"]] and [x["from"] for x in r1["steps"]] == ["plan"] * 3,
       "models: Fable's pick and its one line why are on each step; a person's files stay as they are", r1["steps"])
    ck(any("'Sonnet'" in ln and "never Sonnet or Haiku" in ln for ln in r1["models"]) and r1["models"][0].startswith("models: the splitter picked 2 of 3")
       and "1 left to Build Studio's word lists, the fallback (step 3" in r1["models"][0],
       "models: a pick that is not Fable or Opus is not taken, the word lists decide for that step, and the split log says which decided", r1["models"])

    # 2. set by hand: on a step, and on the whole plan; it always wins and the splitter is told
    asked = []
    hand = {**plan, "steps": [{**plan["steps"][0], "model": "opus"}, plan["steps"][1], {**plan["steps"][2], "modelPick": "fable", "model": "opus"}]}
    r2 = SP.split(hand, R, asker=answers([
        {"files": [], "model": "Fable", "modelWhy": "schema"}, {"files": [], "model": "Fable", "modelWhy": "unsure"}, {"files": [], "model": "Opus", "modelWhy": "tests"}], asked))
    ck(who(r2) == [("opus", "hand"), ("fable", "splitter"), ("fable", "hand")] and r2["steps"][0]["modelWhy"] == "set by hand on the step"
       and asked[0].count("[model set by hand: Opus, keep it]") == 1 and asked[0].count("[model set by hand: Fable, keep it]") == 1,
       "models: a model set by hand on a step wins over the splitter's pick (modelPick as Build Studio hands it over, or a plain step's model), and the splitter is told to keep it", [r2["steps"], asked[:1]])
    ck(r2["models"][0] == "models: the splitter picked 1 of 3; 2 set by hand (kept)", "models: the log counts what was set by hand", r2["models"])

    def never(_p: str, _r: Path) -> tuple[str, str]:
        raise AssertionError("the model pass was asked")

    r3 = SP.split({**plan, "model": "fable"}, R, asker=never)
    ck(who(r3) == [("fable", "hand")] * 3 and r3["steps"][0]["modelWhy"] == "set by hand for the whole plan" and not r3["model"]["asked"],
       "models: a model set by hand for the whole plan is every step's, and no pass is asked for models then", r3["steps"])

    # 3. the splitter cannot answer: the word lists decide, and the log says why
    r4 = SP.split(plan, R, asker=lambda _p, _r: ("", "the model pass is off (test)"))
    ck(who(r4) == [("", "words")] * 3 and "3 left to Build Studio's word lists" in r4["models"][0] and "the model pass is off (test)" in r4["models"][0] and "the splitter picked 0 of 3" in r4["models"][0],
       "models: when the splitter cannot answer, every step is left to the word lists and the log says so, with the reason", r4["models"])
    r4b = SP.split(plan, R, asker=answers([{"files": []}, {"files": []}, {"files": []}], []))
    ck(who(r4b) == [("", "words")] * 3 and "it named no model of its own, Fable or Opus, for them" in r4b["models"][0], "models: an answer that names no model leaves the steps to the word lists", r4b["models"])

    # 4. a pick made before the take is kept at the take and not asked for again
    before = {**plan, "steps": [{**s, "splitModel": m, "splitModelWhy": "picked before"} for s, m in zip(plan["steps"], ("fable", "opus", "opus"))]}
    r5 = SP.split(before, R, asker=never, keep=True)
    ck(who(r5) == [("fable", "splitter"), ("opus", "splitter"), ("opus", "splitter")] and r5["steps"][0]["modelWhy"] == "picked before",
       "models: the splitter's pick of before the take stands at the take; the pass is not asked a second time", r5["steps"])

    # 5. the design: Fable's pick and why per build step; work from a planning step set by hand keeps its model
    dplan = {"id": "p-d", "title": "Deals Desk", "steps": [
        {"id": "p-a", "title": "Deals model", "text": "Change the model.", "model": "opus"},
        {"id": "p-b", "title": "Deals screen", "text": "Add the screen.", "modelPick": "fable", "model": "fable"},
        {"id": "p-c", "title": "Deals index", "text": "Wire the index.", "modelPick": "", "model": "fable", "modelFrom": "auto"}]}
    row = lambda title, f, covers, **kw: {"title": title, "text": f"Do {title}.", "files": [PL + f], "dependsOn": [], "why": "its own file", "minutes": 20, "covers": covers, **kw}  # noqa: E731
    asked = []
    d1 = SP.design(dplan, R, slots=3, asker=answers([
        row("Model and screen", "model.ts", ["p1", "p2"], model="Opus", modelWhy="plain plugin work"),
        row("Model tests", "model.test.ts", ["p1"], model="Fable", modelWhy="unsure"),
        row("Index", "index.ts", ["p3"], model="Opus", modelWhy="wiring on the framework")], asked))
    ds = d1["steps"]
    ck(d1["by"] == "fable" and [(x["model"], x["modelBy"], x["modelPick"]) for x in ds] == [("fable", "hand", "fable"), ("opus", "hand", "opus"), ("opus", "splitter", "")]
       and ds[0]["modelWhy"] == "set by hand on the plan's step 2" and ds[2]["modelWhy"] == "wiring on the framework" and ds[2].get("splitModel") == "opus" and "splitModel" not in ds[0],
       "design: a build step doing the work of a planning step with a model set by hand keeps it (Fable when two differ); the others run on Fable's own pick, with its why", ds)
    ck("p1. Deals model [model set by hand: Opus, keep it]" in asked[0] and "p2. Deals screen [model set by hand: Fable, keep it]" in asked[0] and "p3. Deals index\n" in asked[0]
       and any("[Opus (the splitter picked: wiring on the framework), 20 min]" in ln for ln in d1["log"]) and any("[Fable (by hand: set by hand on the plan's step 2), 20 min]" in ln for ln in d1["log"])
       and d1["models"] == ["models: the splitter picked 1 of 3; 2 set by hand (kept)"],
       "design: the brief marks only the planning steps set by hand (never a model the word lists resolved), and the log says who picked each step's model", [asked[0][-900:], d1["log"], d1["models"]])
    again = SP.split({**dplan, "steps": ds}, R, asker=never, keep=True)
    ck(who(again) == [("fable", "hand"), ("opus", "hand"), ("opus", "splitter")],
       "design: the designed steps read again by split keep who picked (by hand stays by hand, the splitter's pick is not asked again)", again["steps"])

    free = {**dplan, "steps": [{k: v for k, v in s.items() if k not in ("model", "modelPick")} for s in dplan["steps"]]}
    bad = [row("All of it", "model.ts", ["p1", "p2", "p3"], model="Haiku", modelWhy="small")]
    nowhy = [row("All of it", "model.ts", ["p1", "p2", "p3"], model="Opus")]
    good = [row("All of it", "model.ts", ["p1", "p2", "p3"], model="Opus", modelWhy="plugin work")]
    seq = iter([bad, good])
    d2 = SP.design(free, R, asker=lambda _p, _r: (json.dumps({"steps": next(seq)}), ""))
    ck(d2["by"] == "fable" and d2["asks"] == 2 and "never Sonnet or Haiku" in d2["refused"][0][0] and d2["steps"][0]["model"] == "opus",
       "design: a build step on Haiku is refused and asked again once", [d2["by"], d2["refused"]])
    seq = iter([nowhy, good])
    d3 = SP.design(free, R, asker=lambda _p, _r: (json.dumps({"steps": next(seq)}), ""))
    ck(d3["asks"] == 2 and "not why" in d3["refused"][0][0], "design: a model without its one line why is refused and asked again once", d3["refused"])
    d4 = SP.design({**free, "model": "fable"}, R, asker=answers(nowhy, []))
    ck(d4["by"] == "fable" and [(x["model"], x["modelBy"], x["modelWhy"]) for x in d4["steps"]] == [("fable", "hand", "set by hand for the whole plan")],
       "design: a model set by hand for the whole plan is every build step's, whatever the answer names", d4["steps"])

    # 6. the host tells Build Studio the pick with the step, before the take and at it; never one for a step set by hand
    class Studio:
        def __init__(self, q: list[dict[str, Any]]):
            self.q, self.reports = q, []

        def control(self) -> dict[str, Any]:
            return {"paused": False}

        def queued(self) -> list[dict[str, Any]]:
            return self.q

        def report(self, rep: dict[str, Any], by: str = "") -> dict[str, Any]:
            self.reports.append(rep)
            return {"ok": True}

    q = [{"id": "q1", "title": "Deals Desk", "steps": [{"id": "s1", "title": "Model", "text": "change model.ts", "files": [PL], "status": "todo"},
                                                        {"id": "s2", "title": "Screen", "text": "change screen.ts", "files": [PL], "status": "todo", "modelPick": "opus", "model": "opus"}]}]
    st = Studio(q)
    old_root, old_split = PV.launcher.root, PV.splitter.split
    PV.launcher.root = lambda: R
    PV.splitter.split = lambda item, repo, asker=None, keep=False: old_split(item, repo, keep=keep, asker=answers([
        {"files": [f"{PL}model.ts"], "model": "Fable", "modelWhy": "the data model"}, {"files": [f"{PL}screen.ts"], "model": "Fable", "modelWhy": "unsure"}], []))
    PV._PRESPLIT.clear()
    try:
        PV.work_out_queued(st, "test")
    finally:
        PV.launcher.root, PV.splitter.split = old_root, old_split
    told = (st.reports or [{}])[0].get("steps") or []
    ck(len(told) == 2 and told[0].get("splitModel") == "fable" and told[0].get("splitModelWhy") == "the data model" and "splitModel" not in told[1],
       "host: the splitter's pick is told to Build Studio with the step (splitModel and its why); none is told for a step whose model was set by hand", st.reports)
