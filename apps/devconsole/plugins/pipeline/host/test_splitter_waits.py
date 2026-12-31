"""The pass after the design adds no waits the design did not give (Dec 30 2026, build p-3c090577).

    python3 apps/devconsole/plugins/pipeline/host/test_splitter_waits.py      (exit 1 on a failure)
    run(SP, check, tmp)                                                       (from the plugin's test.py)

On p-4e1ab339 Fable's design said 6 steps could start at once; the file pass after it cut that to 2 (two steps listing
the same file were put in order, and paths a step's text only mentions were counted as files it changes). host/together.py
gives a step beside another its own worktree and brings a real clash together, so those waits are not needed.

Fails when:
- a design of 6 independent steps ("dependsOn": [] each), some listing the same file and some whose text mentions
  another step's file, does not come out with 6 steps that can start at once
- a file a step's text only mentions is in its files, or a design step's files are not the ones the design gave
- the model pass, asked again over the design's steps, adds a wait or a file the design did not give
- a "Prove it" step a person wrote in the plan does not wait for every step before it (the splitter makes none of its
  own since Dec 31 2026: host/test_splitter_no_prove.py, run from here too)
- a wait the design gave is lost
"""
from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable

PL = "apps/devconsole/plugins/deals/"
FILES = ("plugin.json", "model.ts", "screen.ts", "export.ts", "list.ts", "help.md", "index.ts", "server.py")


def scratch(tmp: Path) -> Path:
    r = tmp / "waits-repo"
    for p in FILES:
        (r / PL / p).parent.mkdir(parents=True, exist_ok=True)
        (r / PL / p).write_text(json.dumps({"label": "Deals Desk"}) if p == "plugin.json" else "x\n")   # axf-data: not data (a test's scratch repo)
    return r


def row(n: int, files: list[str], text: str = "", deps: list[str] | None = None, title: str = "") -> dict[str, Any]:
    return {"title": title or f"Part {n}", "text": text or f"Do part {n}.", "files": [PL + f for f in files], "dependsOn": deps or [],
            "why": "its own part" if not deps else "it needs the earlier step's output", "minutes": 10, "model": "Opus",
            "modelWhy": "plain code", "covers": ["p1"]}


PLAN = {"id": "p-waits", "title": "Deals Desk: six parts", "steps": [{"id": "pa", "title": "Six parts", "text": "Build the six parts."}]}
SIX = [
    row(1, ["model.ts"]),
    row(2, ["model.ts", "screen.ts"]),                                           # the same file as step 1
    row(3, ["export.ts"], f"Write the exporter; it reads {PL}model.ts and {PL}list.ts."),   # mentions others' files
    row(4, ["list.ts"], "Then the list. See step 1."),                           # words that once made it wait
    row(5, ["help.md"], f"The help page, next to {PL}screen.ts."),
    row(6, ["server.py"]),
]


def run(SP: Any, check: Callable[[bool, str], None], tmp: Path) -> None:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1500]}")
        check(bool(ok), name)

    R = scratch(tmp)
    asked: list[str] = []

    def asker(design: list[dict[str, Any]], extra: list[dict[str, Any]] | None = None) -> Callable[[str, Path], tuple[str, str]]:
        def ask(prompt: str, _r: Path) -> tuple[str, str]:
            asked.append(prompt)
            if "Design the build steps for the plan below" in prompt:
                return json.dumps({"steps": design}), ""
            return json.dumps({"steps": extra or []}), ""
        return ask

    # 1. six independent steps: all six start at once, after the design and after the file pass over its steps
    d = SP.design(PLAN, R, 6, asker=asker(SIX))
    ck(d["by"] == "fable" and [x["after"] for x in d["steps"]] == [[]] * 6, "waits: the design's 6 independent steps all start at once", [x["after"] for x in d["steps"]])
    made = [{**x, "status": "todo"} for x in d["steps"]]
    # the model pass, if it is asked again, names waits and extra files: none of them is taken for a design's step
    noisy = [{"step": f"s{i}", "files": [PL + "index.ts"], "dependsOn": [f"s{i - 1}"] if i > 1 else [], "why": "x", "model": "Opus", "modelWhy": "x"} for i in range(1, 7)]
    res = SP.split({**PLAN, "steps": made}, R, asker=asker(SIX, noisy), keep=True)
    ck([x["after"] for x in res["steps"]] == [[]] * 6,
       "waits: the file pass adds no wait: not for two steps on one file, not for words like \"Then\" or \"See step 1\", not for the model pass's",
       [x["after"] for x in res["steps"]])
    ck(sum(1 for x in res["steps"] if not x["after"]) == 6, "waits: 6 steps that can start at once stay 6 (p-4e1ab339 was cut to 2)")

    # 2. files: the ones the design gave, never paths the text only mentions
    files = [x["files"] for x in res["steps"]]
    ck(files == [s_["files"] for s_ in SIX], "waits: every step's files are the ones the design gave", files)
    ck(PL + "model.ts" not in files[2] and PL + "list.ts" not in files[2] and PL + "screen.ts" not in files[4],
       "waits: a file a step's text only mentions is not in its files", [files[2], files[4]])
    ck(all(PL + "index.ts" not in f for f in files), "waits: the model pass adds no file to a design's step", files)

    # 3. a design step with no files keeps none (its text's paths are not picked out of it) and adds no wait
    bare = [{**x, "status": "todo", **({"files": []} if i == 2 else {})} for i, x in enumerate(d["steps"])]
    r3 = SP.split({**PLAN, "steps": bare}, R, asker=lambda _p, _r: ("", "off"), keep=True)
    ck(r3["steps"][2]["files"] == [] and [x["after"] for x in r3["steps"]] == [[]] * 6,
       "waits: a design step that lists no file picks none out of its text, and no step waits because of it",
       [r3["steps"][2]["files"], [x["after"] for x in r3["steps"]]])

    # 4. a "Prove it" step a person wrote in the plan still waits for every step before it, and a wait the design gave is kept
    plan_p = {**PLAN, "steps": [*PLAN["steps"], {"id": "pb", "title": "Prove it", "text": "Prove it: open the list."}]}
    proved = [*SIX[:3], row(4, ["list.ts"], deps=["s1"]), {**row(7, ["index.ts"], "Prove it: open the list.", title="Prove it: the list"), "covers": ["p2"]}]
    dp = SP.design(plan_p, R, 6, asker=asker(proved))
    rp = SP.split({**PLAN, "steps": [{**x, "status": "todo"} for x in dp["steps"]]}, R, asker=lambda _p, _r: ("", "off"), keep=True)
    ck(dp["by"] == "fable" and dp["asks"] == 1 and [x["after"] for x in rp["steps"]] == [[], [], [], ["s1"], ["s1", "s2", "s3", "s4"]],
       "waits: a \"Prove it\" step a person wrote waits for every step before it, and a wait the design gave is kept",
       [x["after"] for x in rp["steps"]])
    # even when the step handed over lost its waits: the pass puts "Prove it"'s back
    lost = [{**x, "status": "todo", "after": [] if i == 4 else x["after"]} for i, x in enumerate(dp["steps"])]
    rl = SP.split({**PLAN, "steps": lost}, R, asker=lambda _p, _r: ("", "off"), keep=True)
    ck(rl["steps"][4]["after"] == ["s1", "s2", "s3", "s4"], "waits: a \"Prove it\" build step waits for every step before it, whatever it was handed", rl["steps"][4]["after"])

    # 5. a plan's own steps (no design: the loud fallback) are split the way of before
    own = SP.split({**PLAN, "steps": [{"id": "a", "title": "One", "files": [PL + "model.ts"]}, {"id": "b", "title": "Two", "files": [PL + "model.ts"]}]},
                   R, asker=lambda _p, _r: ("", "off"))
    ck(own["steps"][1]["after"] == ["a"], "waits: a plan's own steps on one file are still put in order (the fallback, unchanged)", own["steps"])

    # 6. the splitter never makes a separate step that only tries out what the others built (Dec 31 2026): the file beside this one
    spec = importlib.util.spec_from_file_location("pipeline_splitter_no_prove", Path(__file__).resolve().parent / "test_splitter_no_prove.py")
    NP = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(NP)
    NP.run(SP, check, tmp)


if __name__ == "__main__":
    here = Path(__file__).resolve().parent
    sys.path.insert(0, str(here.parent))
    spec = importlib.util.spec_from_file_location("host", here / "__init__.py", submodule_search_locations=[str(here)])
    pkg = importlib.util.module_from_spec(spec)
    sys.modules["host"] = pkg
    import importlib as _il
    SP = _il.import_module("host.splitter")
    bad: list[str] = []

    def check(ok: bool, name: str) -> None:
        print(("  ok   " if ok else "  FAIL ") + name)
        if not ok:
            bad.append(name)

    with tempfile.TemporaryDirectory(prefix="pv1-waits-") as t:
        run(SP, check, Path(t))
    print(f"{'FAILED' if bad else 'passed'}: {len(bad)} failure(s)")
    sys.exit(1 if bad else 0)
