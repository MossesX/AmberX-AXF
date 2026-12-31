"""A split scored on paper before the build takes it (build p-a22af5e9, host/split_score.py).

    python3 apps/devconsole/plugins/pipeline/host/test_split_score.py      (exit 1 on a failure)

Fails when:
1. desktop part 2 (1.3 of 6 slots busy, four steps one after another on the same screen files) or the X Gallery
   port (1.4 of 6 over 7 hours), split again wider, do not come out with a shorter longest chain and more busy
   slots, or better() does not pick the wider split
2. a split drops a step of its plan and covers_all() does not say so
3. a one-line fix does not stay one step (in_the_way gives None and small_note says it is left small)
4. a chain a -> b -> c is not the sum of its minutes; six independent steps do not keep 6 slots busy
5. the log line does not read "N steps, about M minutes, B of 6 slots busy; the longest wait is ..."
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import split_score as ss  # noqa: E402

FAILS: list[str] = []


def check(ok: bool, what: str) -> None:
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        FAILS.append(what)


def step(sid, minutes, deps=(), why="", files=(), plan=None):
    s = {"id": sid, "title": f"step {sid}", "files": list(files), "dependsOn": list(deps), "why": why,
         "minutes": minutes}
    if plan is not None:
        s["planStep"] = plan
    return s


SCREEN = ["apps/devconsole/desk/build-studio.tsx", "apps/devconsole/desk/build-studio.css"]

# Desktop part 2 as it ran (p-6b1ca5c2): four 30-minute steps one after another on the same screen files, two
# 18-minute side steps. Measured: 1.3 of 6 slots busy on average.
DESKTOP_OLD = [
    step("s1", 30, files=SCREEN, plan="1"),
    step("s2", 30, ["s1"], "same screen files", SCREEN, "2"),
    step("s3", 30, ["s2"], "same screen files", SCREEN, "3"),
    step("s4", 30, ["s3"], "same screen files", SCREEN, "4"),
    step("s5", 18, files=["apps/devconsole/desk/dropdown.tsx"], plan="5"),
    step("s6", 18, files=["apps/devconsole/desk/reading.tsx"], plan="6"),
]
# The same work cut wider: each screen step in two 15-minute halves that run side by side, two joins that need a
# named output, and the side steps.
DESKTOP_WIDE = [
    step("a1", 15, plan="1"), step("a2", 15, plan="1"),
    step("a3", 15, plan="2"), step("a4", 15, plan="2"),
    step("a5", 15, plan="3"), step("a6", 15, plan="3"),
    step("b1", 15, ["a1", "a3", "a5"], "needs `containerRows()` from a1", plan="4"),
    step("b2", 15, ["a2", "a4", "a6"], "needs `subStepList()` from a2", plan="4"),
    step("x5", 18, plan="5"), step("x6", 18, plan="6"),
]

# The X Gallery port as it ran: a chain of six 70-minute steps (7 hours) and three 56-minute side steps.
# Measured: 1.4 of 6 slots busy over 7 hours.
XG_OLD = [step(f"g{i}", 70, [f"g{i - 1}"] if i > 1 else [], "same gallery screen" if i > 1 else "", plan=str(i))
          for i in range(1, 7)] + [step(f"h{i}", 56, plan=f"h{i}") for i in range(1, 4)]
XG_WIDE = ([step(f"p{i}", 35, plan=str(i)) for i in range(1, 7)]
           + [step(f"q{i}", 35, [f"p{i}"], f"needs gallery_part_{i}.ts from p{i}", plan=str(i)) for i in range(1, 7)]
           + [step(f"h{i}", 56, plan=f"h{i}") for i in range(1, 4)])


def main() -> int:
    # 1. The measured splits, and the wider ones.
    d_old, d_wide = ss.score(DESKTOP_OLD), ss.score(DESKTOP_WIDE)
    check(d_old["busyAvg"] == 1.3, f"desktop part 2 as it ran: 1.3 of 6 busy (got {d_old['busyAvg']})")
    check(d_old["longestChain"] == ["s1", "s2", "s3", "s4"], "desktop part 2: the chain is its four screen steps")
    check(d_wide["longestChainMinutes"] < d_old["longestChainMinutes"] and d_wide["busyAvg"] > d_old["busyAvg"],
          f"desktop wide: chain {d_wide['longestChainMinutes']} < {d_old['longestChainMinutes']}, "
          f"busy {d_wide['busyAvg']} > {d_old['busyAvg']}")
    check(ss.better(DESKTOP_OLD, DESKTOP_WIDE) is DESKTOP_WIDE and ss.better(DESKTOP_WIDE, DESKTOP_OLD) is DESKTOP_WIDE,
          "better() picks the wider desktop split either way round")
    x_old, x_wide = ss.score(XG_OLD), ss.score(XG_WIDE)
    check(x_old["busyAvg"] == 1.4 and x_old["minutes"] == 420,
          f"X Gallery as it ran: 1.4 of 6 over 420 minutes (got {x_old['busyAvg']}, {x_old['minutes']})")
    check(x_wide["longestChainMinutes"] < x_old["longestChainMinutes"] and x_wide["busyAvg"] > x_old["busyAvg"],
          f"X Gallery wide: chain {x_wide['longestChainMinutes']} < 420, busy {x_wide['busyAvg']} > 1.4")
    check(ss.better(XG_OLD, XG_WIDE) is XG_WIDE, "better() picks the wider X Gallery split")

    back = ss.in_the_way(d_old, DESKTOP_OLD)
    check(bool(back) and "s1 (30 min) -> s2" in back and "s4 takes 30 minutes" in back
          and "names only the same screen" in back,
          "in_the_way names the chain, the long steps and the same-screen waits")
    check(ss.in_the_way(d_wide, DESKTOP_WIDE) is None, "in_the_way says nothing for the wider split (>= 4 busy)")
    check(ss.in_the_way(x_wide, XG_WIDE) is None, "in_the_way says nothing for the wider X Gallery split")
    check(ss._busy_enough({"busyAvg": 2}, 3) and not ss._busy_enough({"busyAvg": 1.9}, 3),
          "the four-of-six bar scales with the slot count")

    # 2. Nothing of a plan is dropped.
    plan_desk = ["1", "2", "3", "4", "5", "6"]
    check(ss.covers_all(plan_desk, DESKTOP_OLD) and ss.covers_all(plan_desk, DESKTOP_WIDE),
          "both desktop splits cover every plan step")
    check(ss.covers_all([str(i) for i in range(1, 7)] + ["h1", "h2", "h3"], XG_WIDE),
          "the wider X Gallery split covers every plan step")
    check(not ss.covers_all(plan_desk, [s for s in DESKTOP_WIDE if s["planStep"] != "5"]),
          "covers_all is False when a split drops a plan step")

    # 3. A one-line fix stays one step.
    fix = [step("s1", 4, files=["apps/devconsole/desk/button.tsx"])]
    f = ss.score(fix)
    check(ss.in_the_way(f, fix) is None, "in_the_way gives None for a one-line fix")
    check("left small" in ss.small_note(f) and ss.small_note(f).startswith("1 step,"), "small_note says it is left small")

    # 4. Chains and slots.
    abc = [step("a", 5), step("b", 7, ["a"], "needs a.out"), step("c", 11, ["b"], "needs b.out")]
    s = ss.score(abc)
    check(s["longestChainMinutes"] == 23 and s["minutes"] == 23 and s["longestChain"] == ["a", "b", "c"],
          "a -> b -> c is the sum of its minutes")
    six = [step(f"i{n}", 10) for n in range(6)]
    s6 = ss.score(six)
    check(s6["busyAvg"] == 6 and s6["busyOverTime"] == [[0, 6], [10, 0]] and not s6["holds"],
          "six independent steps keep 6 slots busy")
    seven = ss.score(six + [step("i6", 30)])
    check(seven["longestChain"] == ["i6"] and seven["holds"][0]["waitsOn"] == "a free slot"
          and seven["holds"][0]["step"] != "i6", "the step with the longest chain goes first; the rest wait on a slot")

    # 5. The log line.
    line = ss.log_line(d_old)
    check(re.fullmatch(r"6 steps, about \d+ minutes, 1 of 6 slots busy; the longest wait is s4, about 90 minutes on s3\.",
                       line) is not None, f"log line shape: {line}")
    check(ss.log_line(s6) == "6 steps, about 10 minutes, 6 of 6 slots busy; nothing waits.", "log line with no wait")

    print(f"\n{'FAILED: ' + str(len(FAILS)) if FAILS else 'all passed'}")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
