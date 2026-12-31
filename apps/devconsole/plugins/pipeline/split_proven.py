"""The splitter is never again told to keep the plan's steps as they are (Dec 29 2026), and the dry run that shows
the old way and the new way side by side (dry_split.py --compare).

    run(SP, PV, DS, check, tmp, D)   SP = the splitter module, PV = the pipeline module (host/), DS = dry_split.py, D = drive.py

What "told to keep the plan's steps as they are" means here: the prompt that keeps steps (`split_prompt`: "The plan
below is already cut into build steps; keep them as they are") going out for a plan's own steps as the way a build's
steps are made. That was the fault (Dec 2026): 22 planning steps ran as 22 build steps, one at a time. The design
brief (`design_prompt`) is what a take asks now.

Fails when:
- the design brief does not say the plan's steps are planning notes to merge, cut and reorder, does not say how many
  slots there are, or carries the keep instruction in any wording
- a take's first ask is not the design brief, or a design that passes is followed by the keep prompt for the plan's
  own steps
- the keep prompt goes out for a plan's own steps and the answer is not a LOUD fallback (the note and the alert that
  start with SPLITTER FELL BACK), or the fallback's steps are shown as a design
- words carried into a build step from the plan ("From the plan's step 1 …", "Then …") make it wait for a build step:
  a build step waits only on what Fable said (never on a step before it that changes the same file, since Dec 30 2026)
- the design is not given the time real plans took (22 planning steps: 656 s, Dec 29 2026), a model call can outlive
  the pass that asks it (the cron line's own cap), or a pass does not say when it ends
- the host (`split_next`) asks anything before `design`, or a new place in the host's code calls `split` on a plan
  (the places are pinned: the file pass over Fable's own build steps, the loud fallback, and the files of a build
  still waiting in the queue, which never become the steps a build runs)
- the dry run's side by side is wrong: the old way's and the new way's steps, how many start at once, the most slots
  used at the same time (never more than there are slots), every step's model and why, which build steps cover every
  planning step; a planning step no build step covers is not named and the run does not exit 1; a design that fell
  back is shown as a design; a kept answer is not used again
"""
from __future__ import annotations

import contextlib
import io
import json
import re
from pathlib import Path
from typing import Any, Callable

PL = "apps/devconsole/plugins/deals/"
# the keep instruction, in any wording: "keep them as they are", "keep the plan's steps", "already cut into build steps", "do not merge …"
KEEP_RE = re.compile(r"keep\s+(?:them|the(?:se)?\s+(?:plan'?s?\s+)?steps|every\s+step|each\s+step)\b[^.\n]{0,40}\bas\s+(?:they\s+are|it\s+is|written|is)\b"
                     r"|already\s+cut\s+into\s+(?:build\s+)?steps|(?:do\s+not|don't|never)\s+(?:merge|cut|split|reorder|change)\s+(?:or\s+\w+\s+)?(?:them|the\s+(?:plan'?s?\s+)?steps)", re.I)
# where the host may call `split` (host/__init__.py): a new caller is a new way for a plan's own steps to be kept
SPLIT_CALLERS = {"work_out_queued": 1, "split_next": 2}


def scratch(tmp: Path) -> Path:
    r = tmp / "proven-repo"
    for p in ("plugin.json", "model.ts", "index.ts", "screen.ts", "export.ts", "model.test.ts", "screen.test.ts"):
        (r / PL / p).parent.mkdir(parents=True, exist_ok=True)
        (r / PL / p).write_text(json.dumps({"label": "Deals Desk"}) if p == "plugin.json" else "x\n")   # axf-data: not data (a test's scratch repo)
    return r


PLAN = {"id": "p-proven", "title": "Deals Desk: export and a faster list", "notes": "Brett: \"it has to open in under a second\".", "steps": [
    {"id": "pa", "title": "The list opens faster", "text": "The model keeps an index. The list must open in under 1 second."},
    {"id": "pb", "title": "Export the deals", "text": "An export button on the screen and the exporter behind it."},
    {"id": "pc", "title": "Prove it", "text": "Prove it: open the list and export once."}]}
DESIGN = [
    {"title": "An index in the model", "text": "The model keeps an index. The list must open in under 1 second.", "files": [f"{PL}model.ts", f"{PL}model.test.ts"],
     "dependsOn": [], "why": "the model alone", "minutes": 20, "model": "Fable", "modelWhy": "a data model other steps read", "covers": ["p1"]},
    {"title": "The exporter", "text": "The exporter behind the button.", "files": [f"{PL}export.ts"], "dependsOn": [], "why": "a new file of its own",
     "minutes": 15, "model": "Opus", "modelWhy": "plain code in one new file", "covers": ["p2"]},
    {"title": "The export button", "text": "An export button on the screen.", "files": [f"{PL}screen.ts", f"{PL}screen.test.ts"], "dependsOn": [], "why": "the screen alone",
     "minutes": 15, "model": "Opus", "modelWhy": "a button on the framework's controls", "covers": ["p2"]},
    {"title": "Prove it: the list and one export", "text": "Prove it: open the list and export once.", "files": [f"{PL}index.ts"], "dependsOn": ["s1", "s2", "s3"],
     "why": "it proves what steps 1 to 3 built", "minutes": 10, "model": "Opus", "modelWhy": "a click-through", "covers": ["p3"]}]
KEPT = [{"step": f"s{i}", "files": [f"{PL}{f}"], "dependsOn": [], "why": "its part", "model": "Opus", "modelWhy": "plain code"}
        for i, f in enumerate(("model.ts", "screen.ts", "index.ts"), 1)]


def run(SP: Any, PV: Any, DS: Any, check: Callable[..., None], tmp: Path, D: Any = None) -> None:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1500]}")
        check(bool(ok), name)

    R = scratch(tmp)
    is_design = lambda p: "Design the build steps for the plan below" in p  # noqa: E731
    keeps = lambda p: bool(KEEP_RE.search(p))  # noqa: E731

    def asker(design: Any, kept: Any, asked: list[str]) -> Callable[[str, Path], tuple[str, str]]:
        def ask(prompt: str, _r: Path) -> tuple[str, str]:
            asked.append(prompt)
            ans = design if is_design(prompt) else kept
            return (ans if isinstance(ans, str) else json.dumps({"steps": ans})), ""
        return ask

    # 1. the words: the design brief never carries the keep instruction; the old prompt is what the check knows it by
    brief = SP.design_prompt(PLAN, 6, [f"{PL}model.ts"])
    again = SP.design_prompt(PLAN, 6, [f"{PL}model.ts"], refused=["planning step p2 (Export the deals) is covered by no build step"])
    old = SP.split_prompt(PLAN, PLAN["steps"], [[], [], []], [f"{PL}model.ts"])
    ck(keeps(old) and not is_design(old), "never keep: the check knows the old prompt by its words (\"already cut into build steps; keep them as they are\")", old[:200])
    ck(all(keeps(x) for x in ("Keep the plan's steps as they are.", "keep these steps as written", "Do not merge or cut the steps", "keep every step exactly as it is", "never reorder them")),
       "never keep: and the same instruction in other wordings")
    ck(is_design(brief) and not keeps(brief) and not keeps(again), "never keep: the design brief does not tell the splitter to keep the plan's steps, asked the first time or again",
       [m.group(0) for m in KEEP_RE.finditer(brief + again)])
    ck("planning notes, not build steps" in brief and "merge, cut and reorder them into your own build steps" in brief and "there are 6 step slots" in brief
       and "aim for 6 steps that can start at once" in brief and "Planning steps:" in brief and "p3. Prove it" in brief,
       "never keep: the brief says the plan's steps are planning notes to merge, cut and reorder, and how many slots there are to fill", brief[:700])

    # 2. a take: the design brief is what is asked, and a design that passes is never followed by the keep prompt
    asked: list[str] = []
    d = SP.design(PLAN, R, 6, asker=asker(DESIGN, KEPT, asked))
    ck(d["by"] == "fable" and len(asked) == 1 and is_design(asked[0]) and not d.get("loud") and len(d["steps"]) == 4 and [x["title"] for x in d["steps"]] != [s["title"] for s in PLAN["steps"]],
       "never keep: a build's steps are asked for with the design brief, once, and the steps are Fable's own (4 from the plan's 3)", [d["by"], len(asked), d.get("why")])
    made = [{**x, "status": "todo"} for x in d["steps"]]
    SP.split({**PLAN, "steps": made}, R, asker=asker(DESIGN, KEPT, asked), keep=True)
    ck(len(asked) == 1, "never keep: the file pass over Fable's own build steps asks nothing more when each has its files and model", [len(asked)])

    # 2b. found by the first real build of a design (Dec 29 2026): a limit the plan states is carried into every build
    # step that covers it under "From the plan's step 1 …", and those words made every such build step wait for BUILD
    # step 1 (4 that could start at once ran 1, then 3). A build step waits on what Fable said, not on the plan's numbers
    pages = {"id": "p-pages", "title": "Deals Desk: three pages", "steps": [
        {"id": "pp", "title": "A page for each of three parts", "text": "One page each for the model, the screen and the exporter. Each page is at most 40 lines."},
        {"id": "pq", "title": "Then the list of pages", "text": "Then list them. See step 1."}]}
    rows = [{"title": f"The page for {f}", "text": f"Write the page for {f}.", "files": [f"{PL}howto-{i}.md"], "dependsOn": [], "why": "a new file of its own", "minutes": 10,
             "model": "Opus", "modelWhy": "words from one file", "covers": ["p1"]} for i, f in enumerate(("model.ts", "screen.ts", "export.ts"), 1)]
    rows.append({"title": "The list of the pages", "text": "Then list them. See step 1.", "files": [f"{PL}howto.md"], "dependsOn": [3], "why": "it lists the last page",
                 "minutes": 5, "model": "Opus", "modelWhy": "a list", "covers": ["p2"]})
    dp = SP.design(pages, R, 6, asker=asker(rows, KEPT, []))
    passed = SP.split({**pages, "steps": [{**x, "status": "todo"} for x in dp["steps"]]}, R, asker=asker(rows, KEPT, []), keep=True)
    ck(dp["by"] == "fable" and all("From the plan's step 1" in x["text"] and x["carried"] for x in dp["steps"][:3])
       and [x["after"] for x in passed["steps"]] == [[], [], [], ["s3"]],
       "a build step waits on what Fable said it waits on: words carried in from the plan (\"From the plan's step 1\", \"Then\", \"See step 1\") never make it wait for a build step",
       [[x["after"] for x in passed["steps"]], dp.get("why")])
    two = SP.split({**pages, "steps": [{**x, "status": "todo", **({"files": [f"{PL}howto-1.md"]} if i == 1 else {})} for i, x in enumerate(dp["steps"])]}, R, asker=asker(rows, KEPT, []), keep=True)
    ck([x["after"] for x in two["steps"]] == [[], [], [], ["s3"]], "and two build steps on the same file both start at once (host/together.py brings their work together; Dec 30 2026)", [x["after"] for x in two["steps"]])
    keep_plan = SP.split({**pages, "steps": [{**x, "files": [f"{PL}howto-{i}.md"]} for i, x in enumerate(pages["steps"])]}, R, asker=lambda _p, _r: ("", "off"))
    ck(keep_plan["steps"][1]["after"] == ["pp"], "while a plan's own step that says \"Then\" or names a step still waits for it (the way of before, unchanged)", keep_plan["steps"])

    # 3. the keep prompt for a plan's own steps goes out only behind a loud fallback
    asked = []
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        f = SP.design(PLAN, R, 6, asker=asker("I would rather not", KEPT, asked))
    kept_asks = [i for i, p in enumerate(asked) if keeps(p)]
    ck(f["by"] == "fallback" and len(asked) == 3 and [is_design(p) for p in asked] == [True, True, False] and kept_asks == [2],
       "never keep: the keep prompt is asked only after the design brief was asked twice and refused twice", [f["by"], [is_design(p) for p in asked], kept_asks])
    loud = f.get("loud") or {}
    ck(str(loud.get("note", "")).startswith(SP.FALLBACK_LOUD) and (loud.get("alert") or {}).get("reason") == "splitter-fallback" and (loud.get("alert") or {}).get("level") == "error"
       and SP.FALLBACK_LOUD in err.getvalue() and f["log"][0].startswith(SP.FALLBACK_LOUD) and [x["id"] for x in f["steps"]] == ["pa", "pb", "pc"],
       "never keep: and then it is LOUD: the build's note, an error alert and stderr all start with SPLITTER FELL BACK; never silent", [loud, err.getvalue()[:200]])
    for name, got in (("a design that passes", d), ("a fallback", f)):
        ck((got["by"] == "fable") != bool(got.get("loud")), f"never keep: {name} is one or the other: Fable's own steps, or the plan's steps with the loud note")

    # 4. the host: `design` is the first thing a take asks, and `split` is called only from the pinned places
    src = Path(PV.__file__).read_text()
    fn = re.split(r"(?m)^def ", src)
    bodies = {b.split("(", 1)[0]: b for b in fn[1:]}
    take = bodies.get("split_next", "")
    live = take[take.index("if dry_run:   #"):] if "if dry_run:   #" in take else take   # past the dry run, which reports nothing and asks no model
    first_design, first_split = live.find("splitter.design("), live.find("splitter.split(")
    ck(0 <= first_design < first_split, "never keep: at a take the host asks the splitter's design before anything else of the splitter", [first_design, first_split])
    callers = {name: body.count("splitter.split(") for name, body in bodies.items() if "splitter.split(" in body}
    ck(callers == SPLIT_CALLERS, "never keep: `split` (the plan's steps kept) is called from the pinned places only; a new caller is looked at before it is added here", callers)
    ck(re.search(r"if made:[^\n]*\n(?:\s+[^\n]*\n){0,4}?\s+res = splitter\.split\(item, repo, keep=True\)", take) and "res = d[\"split\"] if d.get(\"split\") else splitter.split(item, repo, keep=True)" in take
       and "elif loud:" in take and "FALLBACK_LOUD" in take,
       "never keep: of the two in the take, one is the file pass over Fable's own build steps and the other is behind the loud fallback")
    wq = bodies.get("work_out_queued", "")
    ck("buildSteps" not in wq and "design" not in wq and "\"status\": \"splitting\"" not in wq and "\"status\": \"building\"" not in wq,
       "never keep: the files worked out for a build still in the queue never make its build steps or move it (the take designs it anew)")

    # 4b. found on the real plans (Dec 29 2026): Fable needed 318 s, 325 s and 656 s to design them, and the limit was
    # 420 s for every call, so the biggest fell back. The design has its own limit, and no call outlives its pass
    import os
    import time
    env = {k: os.environ.get(k) for k in (SP.PASS_ENDS, "AXF_PIPELINE_SPLITTER")}
    real_ask = SP.ask
    try:
        os.environ.pop(SP.PASS_ENDS, None)
        ck(SP.DESIGN_TIMEOUT_S >= 700 and SP.ASK_TIMEOUT_S == 420 and SP.budget(SP.DESIGN_TIMEOUT_S) == SP.DESIGN_TIMEOUT_S,
           "time: the design may take longer than the biggest real plan took (656 s); outside a pass a call has its whole limit", [SP.DESIGN_TIMEOUT_S, SP.ASK_TIMEOUT_S])
        os.environ[SP.PASS_ENDS] = "10900"
        ck(SP.budget(780, now=10000.0) == 780 and SP.budget(780, now=10300.0) == 600 - SP.ASK_RESERVE_S and SP.budget(780, now=10890.0) == 0 and SP.budget(420, now=20000.0) == 0,
           "time: inside a pass a call gets what is left of the pass, less the time to report its answer, and nothing once the pass is over",
           [SP.budget(780, now=10000.0), SP.budget(780, now=10300.0), SP.budget(780, now=10890.0)])
        os.environ.pop("AXF_PIPELINE_SPLITTER", None)
        os.environ[SP.PASS_ENDS] = str(time.time() + SP.ASK_RESERVE_S + 20)
        none = real_ask("x", R)
        ck(none[0] == "" and none[1].startswith("no time left in this pass to ask the model"), "time: with under a minute to give, the model is not asked at all, and the reason says so", none)
        os.environ.pop(SP.PASS_ENDS, None)
        limits: list[int] = []
        SP.ask = lambda _p, _r, limit=0: (limits.append(limit), ("", "not here"))[1]
        with contextlib.redirect_stderr(io.StringIO()):
            late = SP.design(PLAN, R, 6)
        ck(limits[:1] == [SP.DESIGN_TIMEOUT_S] and late["by"] == "fallback" and late["asks"] == 1 and (late.get("loud") or {}).get("note", "").startswith(SP.FALLBACK_LOUD),
           "time: the design is asked with its own limit; a model that cannot be reached is not waited on twice, and the fallback is loud", [limits, late.get("why")])
    finally:
        SP.ask = real_ask
        for k, v in env.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
    if D is not None:
        cron = re.search(r"timeout (\d+) python3 \$PIPE_DRIVE pass", (Path(PV.__file__).resolve().parents[5] / "deploy/install-devconsole.sh").read_text())
        ck(cron and int(cron.group(1)) == D.PASS_CAP_S and SP.DESIGN_TIMEOUT_S + SP.ASK_RESERVE_S + 30 <= D.PASS_CAP_S,
           "time: a pass says the cap its cron line really has, and the design's limit fits in it with time to report", [cron and cron.group(1), D.PASS_CAP_S])
        inner, seen = D._one_pass, []
        D._one_pass = lambda dry_run=False: (seen.append(float(os.environ.get(SP.PASS_ENDS) or 0) - time.time()), 0)[1]
        try:
            D.one_pass()
        finally:
            D._one_pass = inner
        ck(len(seen) == 1 and D.PASS_CAP_S - 5 < seen[0] <= D.PASS_CAP_S and os.environ.get(SP.PASS_ENDS) == env[SP.PASS_ENDS],
           "time: every pass says when it must be over while it runs, and takes that back when it ends", [seen, os.environ.get(SP.PASS_ENDS)])

    # 5. the dry run, side by side (dry_split.py --compare): stand-in answers kept in a folder, Build Studio's own rounds
    ans = tmp / "proven-answers"
    ans.mkdir(exist_ok=True)
    keep = lambda name, rows: (ans / name).write_text(json.dumps({"plan": PLAN["id"], "prompt": "", "answer": json.dumps({"steps": rows})}))  # noqa: E731  # axf-data: not data (a test's stand-in answers)
    keep("p-proven.answer.json", KEPT)
    keep("p-proven.design.answer.json", DESIGN)
    copy = DS.the_copy({"plan": {**PLAN, "steps": [{**s, "status": "done", "after": ["zz"]} for s in PLAN["steps"]]}})

    class Off:   # the model itself is never reached: every answer is a kept one
        def __getattr__(self, k: str) -> Any:
            return getattr(SP, k)

        @staticmethod
        def ask(_p: str, _r: Path) -> tuple[str, str]:
            raise AssertionError("a kept answer was not used again")

    c = DS.compare(copy, R, Off(), 6, ans)
    o, n, a, b = c["old"], c["new"], c["oldShape"], c.get("newShape") or {}
    ck(a["steps"] == 3 and o["rounds"] == [[1, 2], [3]] and a["atOnce"] == 2 and a["peak"] == 2 and a["models"] == {"Opus": 3}
       and [s["modelBy"] for s in o["steps"]] == ["splitter"] * 3 and o["steps"][0]["modelWhy"] == "plain code",
       "side by side: the old way is the plan's own 3 steps, with its rounds, what starts at once, the most at the same time, and each step's model and why", [a, o["rounds"]])
    ck(n["by"] == "fable" and b["steps"] == 4 and n["rounds"] == [[1, 2, 3], [4]] and b["atOnce"] == 3 and b["peak"] == 3 and b["models"] == {"Fable": 1, "Opus": 3}
       and b["minutes"] == {"work": 60, "wall": 30} and n["steps"][0]["modelWhy"] == "a data model other steps read" and n["steps"][3]["after"] == [1, 2, 3],
       "side by side: the new way is Fable's own 4 build steps: 3 start at once, 3 slots used at the same time, every step with its model, why and minutes", [b, n["rounds"]])
    ck(n["covers"] == {"1": [1], "2": [2, 3], "3": [4]} and n["uncovered"] == [] and [s["covers"] for s in n["steps"]] == [[1], [2], [2], [3]],
       "side by side: every planning step names the build steps that do its work, and none is left uncovered", n.get("covers"))
    ck(DS.shape({"rounds": [[1, 2, 3, 4, 5, 6, 7, 8]], "steps": []}, 6)["peak"] == 6 and DS.shape({"rounds": [[1], [2]], "steps": []}, 6)["peak"] == 1
       and DS.shape({"rounds": [], "steps": []}, 6)["peak"] == 0,
       "side by side: the most slots used at the same time is the biggest round, never more than there are slots")
    w, md = DS.side_words(c), DS.side_md(c)
    ck("old way (the plan's steps kept): 3 steps in 2 rounds [1, 2] → [3]; 2 start at once; most slots used at the same time: 2" in w
       and "new way (Fable's own build steps): 4 steps in 2 rounds [1, 2, 3] → [4]; 3 start at once; most slots used at the same time: 3" in w
       and "Fable (the splitter picked: a data model other steps read)" in w and "every planning step is covered" in w and "plan step 2 (Export the deals) → build step 2, 3" in w,
       "side by side: said in plain lines", w)
    ck("| Old way (the plan's steps kept as they are) | 3 | 2 | 2 | 2: [1, 2] → [3] | 3 Opus |" in md and "| New way (Fable's own build steps) | 4 | 3 | 3 | 2: [1, 2, 3] → [4] | 1 Fable, 3 Opus |" in md
       and "| 2. Export the deals | 2, 3 |" in md and "(all covered)" in md,
       "side by side: and as tables for a report", md)

    # a planning step no build step covers is named (counted by the dry run itself), and the command exits 1
    lost = {**n, "steps": [{**s, "covers": [x for x in s["covers"] if x != 2]} for s in n["steps"]]}
    lost["covers"] = {str(p["n"]): [s["n"] for s in lost["steps"] if p["n"] in s["covers"]] for p in lost["planning"]}
    lost["uncovered"] = [int(k) for k, v in lost["covers"].items() if not v]
    ck("NOT COVERED: the plan's step 2" in "\n".join(DS.design_words(lost, 6)) and "NOT COVERED: [2]" in DS.side_md({**c, "new": lost}),
       "side by side: a planning step that no build step covers is named, loudly")
    plan_file = tmp / "proven-plan.json"
    plan_file.write_text(json.dumps({"plan": PLAN}))   # axf-data: not data (a test's copy of a plan)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rc = DS.main([str(plan_file), "--compare", "--repo", str(R), "--answers", str(ans), "--model", "off", "--json"])
    got = json.loads(out.getvalue())[0]
    ck(rc == 0 and got["newShape"]["atOnce"] == 3 and got["new"]["uncovered"] == [] and DS.side_words(got) == w and DS.side_md(got) == md,
       "side by side: the command answers the same from the kept answers, with the model off, exits 0, and what it prints as JSON reads back the same",
       [rc, got.get("newShape")])

    # a design that fell back is never shown as a design
    (ans / "p-proven.design.answer.json").write_text(json.dumps({"plan": PLAN["id"], "prompt": "", "answer": "no"}))   # axf-data: not data (a test's stand-in answer)
    (ans / "p-proven.design-2.answer.json").write_text(json.dumps({"plan": PLAN["id"], "prompt": "", "answer": "still no"}))   # axf-data: not data (a test's stand-in answer)
    with contextlib.redirect_stderr(io.StringIO()):
        fb = DS.compare(copy, R, Off(), 6, ans)
    ck(fb["new"]["by"] == "fallback" and "newShape" not in fb and fb["new"]["loud"].startswith(SP.FALLBACK_LOUD) and fb["new"]["asks"] == 2 and "steps" not in fb["new"]
       and "NO DESIGN. SPLITTER FELL BACK" in DS.side_words(fb) and "**The design fell back.** SPLITTER FELL BACK" in DS.side_md(fb),
       "side by side: a design that fell back is shown as no design, with the loud note, never as Fable's steps", fb["new"])
