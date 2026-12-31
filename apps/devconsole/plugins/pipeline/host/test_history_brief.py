"""The splitter's history brief puts the right numbers first (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_history_brief.py      (exit 1 on a failure)

Loads host/history_brief.py on its own (no model, no console). Fails when:
- steps on the plan's own folders do not come before the others
- the numbers of a small build worked out by hand (desktop part 2, one step with a failed try) do not match
- clashed files are not listed most first, or the biggest cause of waiting is not first
- no history does not give an empty text
- the text grows past its length with 200 steps of history
"""
from __future__ import annotations

import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent


def load():
    spec = importlib.util.spec_from_file_location("history_brief", HERE / "history_brief.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    bad: list[str] = []

    def check(ok, what, got=None):
        print(("ok   " if ok else "FAIL ") + what)
        if not ok:
            bad.append(what)
            if got is not None:
                print("     got:", repr(got)[:1500])

    hb = load()
    desk = "apps/devconsole/desk"
    steps = [
        {"title": "Grid styles", "files": ["framework/ui/grid.css"], "plannedMinutes": 10, "realMinutes": 12, "tries": 1},
        {"title": "Desktop part 2: windows", "files": [f"{desk}/windows.ts"], "plannedMinutes": 10, "realMinutes": 20,
         "tries": 1},
        {"title": "Server route", "files": ["services/axf-data/main.py"], "plannedMinutes": 15, "realMinutes": 15,
         "tries": 1},
        {"title": "Desktop part 2: dock", "files": [f"{desk}/dock.ts", f"{desk}/dock.test.ts"], "plannedMinutes": 15,
         "realMinutes": 30, "tries": 2},  # the failed try
        {"title": "Other script", "files": ["framework/cli/other.ts"], "plannedMinutes": 5, "realMinutes": 9},
    ]
    clashes = {"framework/ui/axf.css": 3, f"{desk}/desk.ts": 7, "apps/devconsole/plugins/pipeline/host/splitter.py": 5,
               "never.py": 0}
    speeds = [
        {"id": "p-1", "title": "a", "minutes": 60, "slotsBusyAvg": 3, "longestChainMinutes": 40,
         "lost": [{"cause": "waiting on CI", "minutes": 10}, {"cause": "clash rework", "minutes": 4}]},
        {"id": "p-2", "title": "b", "minutes": 90, "slotsBusyAvg": 4.5, "longestChainMinutes": 50,
         "lost": [{"cause": "clash rework", "minutes": 20}, {"cause": "waiting on CI", "minutes": 5},
                  {"cause": "slot free, nothing ready", "minutes": 2}]},
    ]
    text = hb.brief(steps, clashes, speeds, plan_files=[f"{desk}/menu.ts", "apps/devconsole/desk/menu.css"])
    lines = text.splitlines()
    print(text)

    # steps on the plan's own folders first
    i_own = next((i for i, l in enumerate(lines) if "plan's own folders" in l), -1)
    i_kind = next((i for i, l in enumerate(lines) if "same kinds of file" in l), -1)
    i_else = next((i for i, l in enumerate(lines) if l.startswith("- Elsewhere")), -1)
    check(0 <= i_own < i_kind < i_else, "the plan's own folders come first, then the same kinds of file, then the rest",
          [i_own, i_kind, i_else])
    listed = [l[4:] for l in lines if l.startswith("  - ")]
    check(len(listed) >= 2 and listed[0].startswith("Desktop part 2: dock") and listed[1].startswith("Desktop part 2: windows"),
          "the listed steps start with the ones on the plan's folders (newest first)", listed)

    # desktop part 2 worked out by hand: planned (10+15)/2 = 12.5, real (20+30)/2 = 25, 1 of 2 tried again
    check(i_own >= 0 and "2 steps, planned 12.5 min on average, really took 25 min; 1 of 2 needed a second try"
          in lines[i_own], "desktop part 2's numbers match the ones worked out by hand", lines[i_own] if i_own >= 0 else text)
    check("Desktop part 2: dock: planned 15 min, really 30 min, 2 tries" in text, "the step with a failed try shows 2 tries")
    # the same kinds (.ts, .css) only: Grid styles + Other script (no tries = one try): (10+5)/2, (12+9)/2
    check(i_kind >= 0 and "2 steps, planned 7.5 min on average, really took 10.5 min; 0 of 2" in lines[i_kind],
          "same-kind steps are counted apart, a missing tries counts as one try", lines[i_kind] if i_kind >= 0 else text)

    # clashed files most first, zero counts left out
    order = [l for l in lines if l.startswith("- ") and l.endswith(("clash", "clashes"))]
    check([l.split(":")[0] for l in order] == [f"- {desk}/desk.ts", "- apps/devconsole/plugins/pipeline/host/splitter.py",
                                              "- framework/ui/axf.css"], "clashed files are listed most first", order)
    check("never.py" not in text, "a file with no clashes is left out")

    # what made builds wait: summed over the builds, biggest first
    i_wait = next((i for i, l in enumerate(lines) if l.startswith("What made builds wait")), -1)
    causes = lines[i_wait + 2:i_wait + 5] if i_wait >= 0 else []
    check(causes == ["- clash rework: 24 min", "- waiting on CI: 15 min", "- slot free, nothing ready: 2 min"],
          "the causes are summed and the biggest is first", causes)
    check("took 75 min on average, the longest chain 45 min, 3.8 slots busy on average" in text,
          "the build averages match the ones worked out by hand")

    # no history = empty text, so the brief is unchanged
    check(hb.brief([], {}, []) == "", "no history gives an empty text")
    check(hb.brief(None, None, None, plan_files=["a/b.py"]) == "", "nothing at all (None) gives an empty text")
    check(hb.brief([], {"x.py": 0}, [], last=20) == "", "only zero clash counts gives an empty text")
    check(hb.brief(steps, {}, [], last=0) == "", "last=0 reads no steps or builds")

    # length with 200 steps and 200 builds of history
    big_steps = [{"title": f"Step {i} " + "word " * 40, "files": [f"apps/x{i % 7}/f{i}.py"], "plannedMinutes": 10,
                  "realMinutes": 10 + i % 9, "tries": 1 + i % 3} for i in range(200)]
    big_clash = {f"apps/x/file{i}.py": i for i in range(200)}
    big_speeds = [{"id": f"p-{i}", "title": "t", "minutes": 50 + i, "slotsBusyAvg": 2, "longestChainMinutes": 30,
                   "lost": [{"cause": f"cause {j}", "minutes": j + 1} for j in range(12)]} for i in range(200)]
    big = hb.brief(big_steps, big_clash, big_speeds, plan_files=["apps/x3/new.py"])
    check(0 < len(big.splitlines()) <= hb.MAX_LINES, f"200 steps of history stay within {hb.MAX_LINES} lines",
          len(big.splitlines()))
    check(len(big) <= 4000, "and within about 4000 characters", len(big))
    check("last 20 finished steps" in big and "last 20 builds" in big, "only the last 20 steps and builds are read")
    check(big.splitlines()[0].startswith("The last builds' numbers"), "the text opens with its heading line")

    print(f"\n{'FAILED' if bad else 'passed'}: {len(bad)} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
