"""The splitter's speed brief says every limit word for word (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_split_brief.py      (exit 1 on a failure)

Loads host/split_brief.py on its own (no model, no console). Fails when:
- a text does not load or is empty
- a limit Brett set is not in the text word for word: 10 to 15 minutes; "Same screen", "same topic" and "same file" are
  not reasons; one minute at most; the count of the plan's steps is no limit
- the goal does not name the slot count it is given, or the schema note does not name the quickCheck field's shapes
"""
from __future__ import annotations

import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent


def load():
    spec = importlib.util.spec_from_file_location("split_brief", HERE / "split_brief.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    bad: list[str] = []

    def check(ok, what):
        print(("ok   " if ok else "FAIL ") + what)
        if not ok:
            bad.append(what)

    b = load()
    texts = {
        "goal_text": b.goal_text(),
        "shapes_first_text": b.shapes_first_text(),
        "waits_text": b.waits_text(),
        "quick_check_text": b.quick_check_text(),
        "split_step_schema_note": b.split_step_schema_note(),
    }
    for name, t in texts.items():
        check(isinstance(t, str) and t.strip() != "", f"{name}() loads and is not empty")

    goal, shapes, waits, quick, note = texts.values()
    check("10 to 15 minutes" in goal, "goal: a step is about 10 to 15 minutes")
    check("the count of the plan's steps is no limit" in goal, "goal: the count of the plan's steps is no limit")
    check("Keep all 6 slots full from the first minute" in goal, "goal: default 6 slots, full from the first minute")
    check("longest chain of steps" in goal and "as short as it can be" in goal, "goal: longest chain as short as it can be")
    check("all 9 slots" in b.goal_text(9), "goal: names the slot count it is given")
    check("Nothing of the plan is dropped" in goal, "goal: nothing of the plan is dropped")
    check("one short first step makes just that" in shapes and "a data shape, a command name, a function" in shapes,
          "shapes first: one short first step makes the shared thing")
    check('"Same screen", "same topic" and "same file" are not reasons' in waits, "waits: same screen/topic/file are not reasons")
    check("names that exact thing" in waits, "waits: the split names the exact thing waited for")
    check("A one-line fix stays one step" in waits and "left small" in waits, "waits: a small plan stays small")
    check("may start at the same time" in waits and "is split first" in waits, "waits: same file side by side; big file split first")
    check("one minute at most" in quick, "quick check: one minute at most")
    check("A step runs no tests" in quick and "need nobody's yes" in quick, "quick check: no tests per step; the splitter decides")
    check("The split log says which steps got one and why" in quick, "quick check: the split log says which and why")
    check('"quickCheck": null' in note and '{"files": [paths], "why": "one line"}' in note, "schema note: quickCheck shapes")
    check("one minute at most" in note, "schema note: one minute at most")
    check(b.all_texts() == list(texts.values()), "all_texts() gives every block in order")

    print(f"\n{len(bad)} failed" if bad else "\nall passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
