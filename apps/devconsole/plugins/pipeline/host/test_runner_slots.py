"""The runner plan fills every step slot (Dec 30 2026): no rounds, only `after` holds a step.

    python3 apps/devconsole/plugins/pipeline/host/test_runner_slots.py

Pure: runner.plan_steps and the host's own slot check, no console, no store, nothing started. Fails when, for a build
whose record carries `noRounds: true`:
- 6 independent steps do not all start at once, or not in the plan's order
- a slow step holds a step that does not need it, or a step starts before a step in its `after` list is finished
- two steps on one file do not both start, or a step that lists no files runs alone
- a "Prove it" step starts before every step before it is finished
- a failed step lets a new step start, or the running ones are no longer listed
- more steps start than there are free step slots
- the answer changes shape (the keys host/__init__.py and host/driver.py read)
and when a build without `noRounds: true` no longer runs in rounds.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import host  # noqa: E402
from host.runner import no_rounds, plan_steps  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def step(sid: str, status: str = "todo", after: list[str] | None = None, files: list[str] | None = None, title: str = "", text: str = "") -> dict:
    return {"id": sid, "title": title or f"Step {sid}", "text": text, "status": status, "after": after or [], "files": files or []}


NEW = {"id": "p-1", "noRounds": True}
OLD = {"id": "p-0"}
KEYS = {"state", "group", "run", "running", "failed", "unplanned", "note"}
alone = lambda ids: [[x] for x in ids]  # noqa: E731 — the splitter's worst case: every step in a round of its own

# which rule a build runs by
check(no_rounds(NEW) and not no_rounds(OLD) and not no_rounds(None) and not no_rounds({"noRounds": "true"}) and not no_rounds({"noRounds": False}),
      "a build runs by the new rule only when its record carries noRounds: true")

# 1. 6 independent steps all start at once, in the plan's order, whatever the groups say
six = [step(x) for x in "abcdef"]
p = plan_steps(alone("abcdef"), six, NEW)
check(p["state"] == "run" and p["run"] == list("abcdef") and not p["running"] and not p["failed"], "6 independent steps all start at once, in the plan's order", p)
check(set(p) == KEYS and p["group"] == 1 and p["unplanned"] == [], "the answer keeps its shape (state, group, run, running, failed, unplanned, note)", p)

# 2. a slow step does not hold a step that does not need it; a step that needs it waits for it
slow = [step("a", "running"), step("b", "done"), step("c", after=["b"]), step("d", after=["a"]), step("e")]
p = plan_steps(alone("abcde"), slow, NEW)
check(p["state"] == "run" and p["run"] == ["c", "e"] and p["running"] == ["a"], "a slow step does not hold a step that does not need it; the step that needs it waits", p)
check("step 1 still running" in p["note"] and "group" not in p["note"] and "round" not in p["note"], "the note names the steps, never a round", p["note"])
slow[0]["status"] = "done"
p = plan_steps(alone("abcde"), slow, NEW)
check(p["run"] == ["c", "d", "e"], "once the step it needs is done, the waiting step is due", p)
slow[0]["status"] = "skipped"
check(plan_steps(alone("abcde"), slow, NEW)["run"] == ["c", "d", "e"], "a skipped step holds nothing either")
only = [step("a", "running"), step("b", after=["a"])]
p = plan_steps(alone("ab"), only, NEW)
check(p["state"] == "wait" and p["run"] == [] and p["running"] == ["a"] and "waiting for step 1" in p["note"], "nothing due while the step every other needs runs: wait", p)

# 3. two steps on one file both start; a step that lists no files does not run alone
same = [step("a", files=["x/a.py"]), step("b", files=["x/a.py"]), step("c"), step("d", files=["x/"])]
p = plan_steps(alone("abcd"), same, NEW)
check(p["state"] == "run" and p["run"] == ["a", "b", "c", "d"], "two steps on one file both start, and a step with no files starts beside them", p)

# 4. a "Prove it" step waits for every step before it, whatever its `after` list says
prove = [step("a", "done"), step("b", "running"), step("c"), step("p", title="Prove it on a phone"), step("z")]
p = plan_steps(alone("abcpz"), prove, NEW)
check(p["run"] == ["c", "z"] and "p" not in p["run"], "a Prove it step waits for every step before it (a step after it does not wait)", p)
for s in prove[:3]:
    s["status"] = "done"
p = plan_steps(alone("abcpz"), prove, NEW)
check(p["run"] == ["p", "z"], "once every step before it is finished the Prove it step is due", p)
by_text = [step("a", "running"), step("p", title="Check it", text="Prove it: open the list and export once.")]
check(plan_steps(alone("ap"), by_text, NEW)["run"] == [], "a step whose words begin with Prove waits the same way")

# 5. a failed step stops new ones from starting while running ones finish
bad = [step("a", "failed"), step("b", "running"), step("c"), step("d", "done")]
p = plan_steps(alone("abcd"), bad, NEW)
check(p["state"] == "blocked" and p["run"] == [] and p["running"] == ["b"] and p["failed"] == ["a"], "a failed step stops new ones from starting; the running ones are still listed", p)
check("step 1 failed" in p["note"] and "step 2 still running" in p["note"], "the note says which step failed and which still run", p["note"])
late = [step("a", "done"), step("b"), step("c", "failed")]
check(plan_steps(alone("abc"), late, NEW)["state"] == "blocked", "a failed step later in the plan blocks too (there is no round to hide it in)")

# 6. the slot limit is kept: the plan names every due step, the host's slot check (unchanged) lets only the free slots start
p = plan_steps(alone("abcdef"), six, NEW)
for total, free in ((6, 2), (6, 0), (6, 6), (3, 3)):
    left, started = free, []
    for sid in p["run"]:   # what a pass does: one start per due step, each asked for a slot first
        if host._slots_full({"stepSlots": {"total": total, "used": total - left, "free": left}}, "p-1", sid) is None:
            started.append(sid)
            left -= 1
    check(started == list("abcdef")[:free], f"{free} of {total} slots free: {free} steps start, in the plan's order, the rest wait their turn", started)

# 7. finished, unsplit and stuck builds
check(plan_steps(alone("ab"), [step("a", "done"), step("b", "skipped")], NEW)["state"] == "all-done", "every step done or skipped: all done")
p = plan_steps([["a"]], [step("a"), step("b")], NEW)
check(p["state"] == "unsplit" and p["unplanned"] == ["b"] and p["run"] == [], "a step the groups don't name is still unplanned: nothing runs", p)
check(plan_steps([], [], NEW)["state"] == "unsplit", "a build with no steps is unsplit")
p = plan_steps(alone("ab"), [step("a", after=["b"]), step("b", after=["a", "gone"])], NEW)
check(p["state"] == "wait" and p["run"] == [] and "step 1 waits for step 2" in p["note"], "steps that wait on each other never start, and the note says so", p)
check(plan_steps(alone("a"), [step("a", after=["gone"])], NEW)["run"] == ["a"], "an after entry that names no step of the build holds nothing")

# 8. a build without noRounds: true still runs in rounds (rewritten from the old rule: one group at a time)
groups = [["a", "b"], ["c"], ["d"]]
rounds = [step("a", "running"), step("b"), step("c"), step("d")]
for build in (OLD, None):
    p = plan_steps(groups, rounds, build) if build is not None else plan_steps(groups, rounds)
    check(p["state"] == "run" and p["group"] == 1 and p["run"] == ["b"] and p["running"] == ["a"] and "group 1" in p["note"],
          "rounds: only the first unfinished group's todo steps run; later groups wait" + ("" if build else " (no build record given)"), p)
rounds[0]["status"], rounds[1]["status"] = "done", "running"
p = plan_steps(groups, rounds, OLD)
check(p["state"] == "wait" and p["group"] == 1 and p["run"] == [], "rounds: a later group never starts before the current one is finished", p)
rounds[1]["status"] = "done"
p = plan_steps(groups, rounds, OLD)
check(p["state"] == "run" and p["group"] == 2 and p["run"] == ["c"], "rounds: the next group starts once the one before is finished", p)
rounds[2]["status"] = "failed"
p = plan_steps(groups, rounds, OLD)
check(p["state"] == "blocked" and p["group"] == 2 and p["failed"] == ["c"] and p["run"] == [], "rounds: a failed step blocks its group", p)
rounds[2]["status"], rounds[3]["status"] = "done", "skipped"
p = plan_steps(groups, rounds, OLD)
check(p["state"] == "all-done" and "3 groups" in p["note"], "rounds: every group finished is all done", p)
check(plan_steps(groups, [step(x) for x in "abcd"], NEW)["run"] == list("abcd"), "the same plan under the new rule starts all four at once")

print(f"runner slots: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
