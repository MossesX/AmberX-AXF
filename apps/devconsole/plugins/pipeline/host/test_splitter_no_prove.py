"""The splitter never makes a separate step that only tries out what the others built (Dec 31 2026, build p-9138be24).

    python3 apps/devconsole/plugins/pipeline/host/test_splitter_no_prove.py   (exit 1 on a failure)
    run(SP, check, tmp)                                                       (from host/test_splitter_waits.py, which the plugin's test.py runs)

Brett, about the "Prove it" step: "Do we need to prove it in every single fucking build?", "It takes up mad time and it
fails a lot", "Why is it even in every plan? I don't ask for it". The splitter's brief named such a step as something a
build has, so the designer made one for plans that had none (desktop part 2, p-6b1ca5c2, step 7). No live model call
here: every answer is a stand-in.

Fails when:
- the brief names a "Prove it" step as something a build has, or does not say: no build step whose only work is to
  prove, try out, drill or check again what other steps built; each step tests its own work; CI checks the whole; a
  check a planning step asks for goes into the step that builds the thing; a check step a person wrote is kept
- a plan with no such step gets one
- a check asked for in a planning step does not end up in the step that builds the thing, or a word of it is dropped
- a check step a person wrote in the plan is not kept as written, is sent back, or does not wait for the steps before it
- a design that comes back with a made-up check step is not sent back once with the reason
- it comes back again and the step is not left out, or anything of it is dropped (its text, the planning steps it
  covers, the files it names), or the steps left have a gap in their ids, a cycle, or a wait on the step that is gone
"""
from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable

PL = "apps/devconsole/plugins/deals/"
FILES = ("plugin.json", "model.ts", "model.test.ts", "screen.ts", "screen.test.ts", "export.ts", "export.test.ts", "index.ts", "drill.mjs")


def scratch(tmp: Path) -> Path:
    r = tmp / "no-prove-repo"
    for p in FILES:
        (r / PL / p).parent.mkdir(parents=True, exist_ok=True)
        (r / PL / p).write_text(json.dumps({"label": "Deals Desk"}) if p == "plugin.json" else "x\n")   # axf-data: not data (a test's scratch repo)
    return r


def row(title: str, text: str, files: list[str], covers: list[str], deps: list[str] | None = None, why: str = "") -> dict[str, Any]:
    return {"title": title, "text": text, "files": [PL + f for f in files], "dependsOn": deps or [],
            "why": why or ("its own part" if not deps else "it needs the earlier step's output"), "minutes": 10, "model": "Opus",
            "modelWhy": "plain code", "covers": covers}


# a plan with no check step: the second planning step asks for a check inside the work it describes
CHECK_LINE = "Test that the export of 500 deals finishes in under 2 seconds."
PLAN = {"id": "p-no-prove", "title": "Deals Desk: a faster list and an export", "steps": [
    {"id": "pa", "title": "The list opens faster", "text": "The model keeps an index."},
    {"id": "pb", "title": "Export the deals", "text": f"An exporter behind an export button on the screen. {CHECK_LINE}"}]}
MODEL = row("An index in the model", "The model keeps an index.", ["model.ts", "model.test.ts"], ["p1"])
EXPORTER = row("The exporter", "The exporter behind the button.", ["export.ts", "export.test.ts"], ["p2"])
BUTTON = row("The export button", "An export button on the screen.", ["screen.ts", "screen.test.ts"], ["p2"], ["s2"], "it calls the exporter step 2 writes")
GOOD = [MODEL, EXPORTER, BUTTON]
# what the designer used to make: a last step that only tries out what the others built, which the plan never asked for
PROVE_TEXT = "Prove it: open the list, press Export once and time it. Keep the drill in drill.mjs."
PROVE = row("Prove it: the list and one export", PROVE_TEXT, ["drill.mjs"], ["p1", "p2"], ["s1", "s2", "s3"], "it proves what steps 1 to 3 built")
AFTER = row("The help page", "A help page for the export.", ["index.ts"], ["p2"], ["s4"], "it shows what the proof found")
# a plan whose last step is a check a person wrote himself
OWN = {"id": "p-own-check", "title": "Deals Desk: a faster list", "steps": [
    {"id": "pa", "title": "The list opens faster", "text": "The model keeps an index."},
    {"id": "pb", "title": "The export button", "text": "An export button on the screen."},
    {"id": "pc", "title": "Prove it on my phone", "text": "Prove it: open the list on a phone and export once."}]}
OWN_CHECK = row("Prove it on my phone", "Prove it: open the list on a phone and export once.", ["drill.mjs"], ["p3"], ["s1"], "it tries out what step 1 built")
OWN_DESIGN = [MODEL, row("The export button", "An export button on the screen.", ["screen.ts"], ["p2"]), OWN_CHECK]


def run(SP: Any, check: Callable[[bool, str], None], tmp: Path) -> None:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1500]}")
        check(bool(ok), "no prove: " + name)

    R = scratch(tmp)

    def asker(*answers: list[dict[str, Any]]) -> tuple[Callable[[str, Path], tuple[str, str]], list[str]]:
        """A stand-in designer: its answers in order (the last one again after that); every brief it was sent is kept."""
        asked: list[str] = []

        def ask(prompt: str, _r: Path) -> tuple[str, str]:
            asked.append(prompt)
            return json.dumps({"steps": answers[min(len(asked), len(answers)) - 1]}), ""
        return ask, asked

    def whole(d: dict[str, Any]) -> str:
        return "\n".join(f"{x['title']}\n{x['text']}" for x in d["steps"])

    def sound(d: dict[str, Any]) -> bool:
        """Ids s1 … sN with no gap, and every wait names an earlier step of the build (so no cycle, no step that is gone)."""
        ids = [x["id"] for x in d["steps"]]
        return ids == [f"s{i + 1}" for i in range(len(ids))] and all(a in ids[:i] for i, x in enumerate(d["steps"]) for a in x["after"])

    # 1. the brief: no check step of its own; the old line and the words "Prove it" are gone from it
    brief = SP.design_prompt(PLAN, 6, [PL + "model.ts"])
    flat = " ".join(brief.split())
    ck("prove it" not in brief.lower() and "depends on every step it proves" not in brief,
       "the brief no longer names a \"Prove it\" step as something a build has", [ln for ln in brief.splitlines() if "prove it" in ln.lower()])
    ck("No build step whose only work is to prove, try out, drill or check again what other steps built" in flat
       and "Each step tests its own work in its own step, and CI checks the whole" in flat
       and "the test for it goes into the build step that builds the thing" in flat,
       "the brief says: no step that only proves, tries out, drills or checks again; each step tests its own work; a check asked for goes into the step that builds the thing", flat[:900])
    ck("The one exception: a planning step that is itself a check of its own, written in the plan by a person" in flat and SP.PERSON_CHECK not in brief,
       "the brief says the one exception (a check step a person wrote is kept), and marks no planning step of a plan that has none")
    own_brief = SP.design_prompt(OWN, 6, [PL + "model.ts"])
    marked = [ln for ln in own_brief.splitlines() if SP.PERSON_CHECK in ln]
    ck(len(marked) == 1 and marked[0].startswith("p3. Prove it on my phone"), "the brief marks the check step a person wrote, and only that one", marked)

    # 2. which step is a check, and whose it is
    ck(all(SP.is_check(t) for t in ("Prove it", "Prove the skins on a phone", "Try it out on the desktop", "Drill: the whole build", "Check it again", "Final check", "End-to-end click-through"))
       and not any(SP.is_check(t, x) for t, x in (("An index in the model", "The model keeps an index."), ("The exporter", "The exporter, with its tests."),
                                                   ("Tests for the model", "Write model.test.ts."), ("Check the sign-in against axHub", "Every sign-in checks against axHub."))),
       "a step that only proves, tries out, drills or checks again is told from a step that builds something (and tests it)")

    # 3. a plan with no such step gets none, and the check a planning step asks for is in the step that builds the thing
    ask, asked = asker(GOOD)
    d = SP.design(PLAN, R, 6, asker=ask)
    ck(d["by"] == "fable" and d["asks"] == 1 and len(d["steps"]) == 3 and not any(SP.is_check(x["title"], x["text"]) for x in d["steps"]) and d["leftOut"] == [],
       "a plan with no such step gets none: the design is taken as it is, asked once", [d["by"], d["asks"], [x["title"] for x in d["steps"]]])
    holders = [x["title"] for x in d["steps"] if CHECK_LINE in x["text"]]
    ck(holders == ["The exporter", "The export button"] and CHECK_LINE in d["steps"][1]["carried"] and CHECK_LINE not in d["steps"][0]["text"],
       "a check asked for in a planning step ends up, word for word, in the steps that build the thing, not in a step of its own", holders)
    ck(d["covers"] == {"pa": ["s1"], "pb": ["s2", "s3"]} and sound(d), "and nothing is dropped: every planning step is covered", d["covers"])

    # 4. a design that comes back with a made-up check step is sent back once, with the reason
    ask, asked = asker([*GOOD, PROVE], GOOD)
    d = SP.design(PLAN, R, 6, asker=ask)
    why = "; ".join(d["refused"][0]) if d["refused"] else ""
    ck(d["by"] == "fable" and d["asks"] == 2 and len(asked) == 2 and len(d["refused"]) == 1 and "build step 4" in why and "Prove it: the list and one export" in why
       and "only proves, tries out or checks again what other steps built" in why and "no planning step is such a check" in why,
       "a design with a made-up check step is sent back once, with the reason", [d["by"], d["asks"], why])
    ck("Your last answer was refused" in asked[1] and "only proves, tries out or checks again what other steps built" in asked[1] and "Your last answer was refused" not in asked[0],
       "the reason is in the brief it is asked again with", asked[1][-600:] if len(asked) > 1 else asked)
    ck(len(d["steps"]) == 3 and d["leftOut"] == [] and not any(SP.is_check(x["title"], x["text"]) for x in d["steps"]),
       "an answer without the step is then taken as it is", [x["title"] for x in d["steps"]])

    # 5. it comes back again: the step is left out, and its text, planning steps and files go to the step it was about
    ask, asked = asker([*GOOD, PROVE, AFTER])
    d = SP.design(PLAN, R, 6, asker=ask)
    titles = [x["title"] for x in d["steps"]]
    ck(d["by"] == "fable" and d["asks"] == 2 and len(asked) == 2 and not d.get("loud") and titles == ["An index in the model", "The exporter", "The export button", "The help page"],
       "a design that comes back with the step again is not asked a third time and does not fall back: the step is left out", [d["by"], d["asks"], titles, d.get("why")])
    ck(d["leftOut"] == [{"title": "Prove it: the list and one export", "into": ["s1", "s2", "s3"]}] and all(PROVE_TEXT in x["text"] for x in d["steps"][:3])
       and PROVE_TEXT not in d["steps"][3]["text"] and all(x["text"].startswith(o["text"]) for x, o in zip(d["steps"], [*GOOD, AFTER])),
       "its text goes, whole, to the steps it was about (the ones it proved), after their own text", d["leftOut"])
    ck(PL + "drill.mjs" in d["steps"][2]["files"] and sum(PL + "drill.mjs" in x["files"] for x in d["steps"]) == 1 and d["steps"][2]["minutes"] == 20
       and d["steps"][2]["covers"] == ["pb", "pa"] and d["covers"] == {"pa": ["s1", "s3"], "pb": ["s2", "s3", "s4"]},
       "the files it names, its minutes and the planning steps it covers go to the last of them: nothing is dropped", [d["steps"][2]["files"], d["steps"][2]["minutes"], d["covers"]])
    ck(sound(d) and [x["after"] for x in d["steps"]] == [[], [], ["s2"], ["s1", "s2", "s3"]],
       "the steps left are numbered with no gap, and a step that waited on the one left out waits on what it waited on: no cycle, no step named that is gone",
       [[x["id"], x["after"]] for x in d["steps"]])
    ck(any("left out" in ln and "Prove it: the list and one export" in ln and "build step 1, 2, 3" in ln for ln in d["log"]), "and the split log says so", d["log"][:3])
    again = SP.split({**PLAN, "steps": [{**x, "status": "todo"} for x in d["steps"]]}, R, asker=lambda _p, _r: ("", "off"), keep=True)
    ck([x["after"] for x in again["steps"]] == [x["after"] for x in d["steps"]] and [x["files"] for x in again["steps"]] == [x["files"] for x in d["steps"]],
       "the file pass after the design keeps those steps as they are", [x["after"] for x in again["steps"]])

    # a made-up check that names no step it proves: its work goes to the steps that do the work of the same planning steps;
    # one that shares none, to the step before it
    loose = {**PROVE, "dependsOn": [], "why": "a try-out", "covers": ["p2"]}
    ask, asked = asker([MODEL, EXPORTER, loose, BUTTON])
    d = SP.design(PLAN, R, 6, asker=ask)
    ck(d["leftOut"] == [{"title": PROVE["title"], "into": ["s2", "s3"]}] and [x["after"] for x in d["steps"]] == [[], [], ["s2"]] and sound(d)
       and PROVE_TEXT in d["steps"][1]["text"] and PL + "drill.mjs" in d["steps"][2]["files"],
       "a made-up check step that names no step goes to the steps that do the same planning step's work", [d["leftOut"], [x["after"] for x in d["steps"]]])
    first = {**PROVE, "title": "Try it out", "text": "Try it out: open the list.", "dependsOn": [], "why": "a try-out", "covers": ["p1"]}
    ask, asked = asker([first, {**MODEL, "covers": ["p1"]}, {**EXPORTER, "covers": ["p2"]}])
    d = SP.design(PLAN, R, 6, asker=ask)
    ck(d["leftOut"] == [{"title": "Try it out", "into": ["s1"]}] and len(d["steps"]) == 2 and "Try it out: open the list." in d["steps"][0]["text"] and sound(d),
       "and one that comes first goes to the step that does its planning step's work", [d["leftOut"], [x["title"] for x in d["steps"]]])

    # 6. the one exception: a check step a person wrote in the plan is kept as written and waits for the steps before it
    ask, asked = asker(OWN_DESIGN)
    d = SP.design(OWN, R, 6, asker=ask)
    last = d["steps"][-1] if d["steps"] else {}
    ck(d["by"] == "fable" and d["asks"] == 1 and d["refused"] == [] and d["leftOut"] == [] and len(d["steps"]) == 3
       and last.get("title") == "Prove it on my phone" and last.get("text") == "Prove it: open the list on a phone and export once." and last.get("covers") == ["pc"],
       "a check step a person wrote in the plan is kept as written: not sent back, not left out", [d["by"], d["asks"], d["refused"], [x["title"] for x in d["steps"]]])
    ck(last.get("after") == ["s1", "s2"], "and it still waits for every step before it, whatever the answer said", last.get("after"))
    # with a person's check in the plan, a second check step the designer made up beside it is still not taken
    extra = row("Drill the export", "Drill: export once and look.", ["drill.mjs"], ["p2"], ["s2"], "it drills what step 2 built")
    ask, asked = asker([MODEL, OWN_DESIGN[1], extra, {**OWN_CHECK, "dependsOn": ["s1", "s3"]}])
    d = SP.design(OWN, R, 6, asker=ask)
    ck(d["asks"] == 2 and [x["title"] for x in d["steps"]] == ["An index in the model", "The export button", "Prove it on my phone"]
       and d["leftOut"] == [{"title": "Drill the export", "into": ["s2"]}] and d["steps"][2]["after"] == ["s1", "s2"] and sound(d)
       and "Drill: export once and look." in d["steps"][1]["text"],
       "only the made-up one is sent back and left out; the person's own check step stays, waiting for the steps before it", [d["asks"], d["leftOut"], [x["title"] for x in d["steps"]]])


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

    with tempfile.TemporaryDirectory(prefix="pv1-no-prove-") as t:
        run(SP, check, Path(t))
    print(f"{'FAILED' if bad else 'passed'}: {len(bad)} failure(s)")
    sys.exit(1 if bad else 0)
