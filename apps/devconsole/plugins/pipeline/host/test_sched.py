"""Scheduler rules (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_sched.py      (exit 1 on a failure)

Loads host/sched.py on its own (pure: no store, no files, no clock). Fails when:
- six slots with two builds are not all filled (the first has two ready steps, the second fills the other four)
- the front build does not get a freed slot back before the second build
- two builds that share a file start side by side on it
- plan order beats the longest chain behind a step
- two (or three) steps of one build on the same file do not all start
- more builds than max_builds run at once
- why_empty gives no line for one of its reasons, or a line when every slot is busy or nothing is queued
- a restart in the middle (the same states read back) picks differently, or a slot stays free with work ready
"""
from __future__ import annotations

import importlib.util
import pathlib
import random
import sys

HERE = pathlib.Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_sched", HERE / "sched.py")
sched = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sched)

fails: list[str] = []
passed = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed
    if ok:
        passed += 1
        print(f"  ok  {what}")
    else:
        fails.append(what)
        print(f"  FAIL {what}" + (f"  (got {got!r})" if got is not None else ""))


def st(sid, files=(), deps=(), minutes=10, state="waiting"):
    return {"id": sid, "files": list(files), "dependsOn": list(deps), "minutes": minutes, "state": state}


def build(bid, *steps):
    return {"id": bid, "steps": list(steps)}


# --- six slots with two builds ---------------------------------------------------------------------------------
a = build("A", st("a1", ["apps/a/one.ts"]), st("a2", ["apps/a/two.ts"]), st("a3", ["apps/a/three.ts"], ["a1", "a2"]))
b = build("B", *[st(f"b{i}", [f"apps/b/f{i}.ts"]) for i in range(1, 7)])
got = sched.pick([a, b], slots=6)
check(len(got) == 6, "six slots with two builds: all six filled", got)
check([s for bid, s in got if bid == "A"] == ["a1", "a2"] or sorted(s for bid, s in got if bid == "A") == ["a1", "a2"],
      "the first build starts its two ready steps", got)
check(sum(1 for bid, _ in got if bid == "B") == 4, "the second build fills the other four", got)
check(got[0][0] == "A" and got[1][0] == "A", "the front build is picked first", got)
check(sched.why_empty([a, b], slots=6) is None, "why_empty: None when every slot is busy")

# --- the front build gets its slot back -------------------------------------------------------------------------
a2 = build("A", st("a1", ["apps/a/one.ts"], state="done"), st("a2", ["apps/a/two.ts"], state="done"),
           st("a3", ["apps/a/three.ts"], ["a1", "a2"]))
b2 = build("B", *[st(f"b{i}", [f"apps/b/f{i}.ts"], state="running" if i <= 4 else "waiting") for i in range(1, 7)])
got = sched.pick([a2, b2], slots=6)
check(got[0] == ("A", "a3"), "a freed slot goes to the front build's ready step first", got)
check(len(got) == 2 and got[1][0] == "B", "the other freed slot goes to the second build", got)
one_slot = build("B", *[st(f"b{i}", [f"apps/b/f{i}.ts"], state="running" if i <= 5 else "waiting") for i in range(1, 7)])
got = sched.pick([a2, one_slot], slots=6)
check(got == [("A", "a3")], "one free slot: the front build gets it, not the second", got)

# --- two builds that share a file do not start side by side on it ------------------------------------------------
x = build("X", st("x1", ["apps/x/file.ts"], state="running"))
y = build("Y", st("y1", ["apps/x/file.ts"]), st("y2", ["apps/y/other.ts"]))
got = sched.pick([x, y], slots=6)
check(("Y", "y1") not in got, "a step of another build on a running file waits", got)
check(("Y", "y2") in got, "its step on another file still starts", got)
x0 = build("X", st("x1", ["apps/x/file.ts"]))
y0 = build("Y", st("y1", ["apps/x/file.ts"]))
got = sched.pick([x0, y0], slots=6)
check(got == [("X", "x1")], "two builds never pick the same file in one pass", got)
xd = build("X", st("x1", ["apps/x/"], state="running"))
got = sched.pick([xd, build("Y", st("y1", ["apps/x/deep/file.ts"]))], slots=6)
check(got == [], "a folder a running step holds counts as meeting a file in it", got)
line = sched.why_empty([x, build("Y", st("y1", ["apps/x/file.ts"]))], slots=6)
check(line is not None and "shares apps/x/file.ts with the running one" in line and "Y" in line,
      "why_empty names the shared file", line)

# --- longest chain first beats plan order ---------------------------------------------------------------------
c = build("C", st("short", minutes=5), st("long", minutes=5), st("t1", deps=["long"], minutes=30),
          st("t2", deps=["t1"], minutes=30))
chain = sched.chain_behind(c)
check(chain == {"short": 5, "long": 65, "t1": 60, "t2": 30}, "chain_behind counts the step itself and the longest chain", chain)
got = sched.pick([c], slots=1)
check(got == [("C", "long")], "longest chain first beats plan order", got)
diamond = build("D", st("r", minutes=1), st("p", ["r"], minutes=2) | {"dependsOn": ["r"]},
                st("q", deps=["r"], minutes=7), st("z", deps=["p", "q"], minutes=1))
check(sched.chain_behind(diamond)["r"] == 9, "chain_behind takes the longer branch", sched.chain_behind(diamond))
loop = build("L", st("l1", deps=["l2"]), st("l2", deps=["l1"]))
check(set(sched.chain_behind(loop)) == {"l1", "l2"}, "a loop in dependsOn does not spin")

# --- ready ------------------------------------------------------------------------------------------------------
r = build("R", st("r1", state="done"), st("r2", deps=["r1"]), st("r3", deps=["r2"]), st("r4", state="running"),
          st("r5", state="failed"), st("r6", deps=["r5"]))
check([s["id"] for s in sched.ready(r)] == ["r2"], "ready: deps all done, not running, done or failed",
      [s["id"] for s in sched.ready(r)])

# --- two (three) steps of one build on the same file all start ---------------------------------------------------
same = build("S", st("s1", ["apps/s/big.ts"]), st("s2", ["apps/s/big.ts"]), st("s3", ["apps/s/big.ts"]))
got = sched.pick([same], slots=6)
check(len(got) == 3, "three steps of one build on the same file all start, each in its own copy", got)
same_run = build("S", st("s1", ["apps/s/big.ts"], state="running"), st("s2", ["apps/s/big.ts"]))
check(sched.pick([same_run], slots=6) == [("S", "s2")], "a running step of the same build on the file is no reason to wait")

# --- max_builds is the most ------------------------------------------------------------------------------------
q = [build(f"Q{i}", st(f"q{i}", [f"apps/q{i}.ts"])) for i in range(4)]
got = sched.pick(q, slots=6, max_builds=2)
check({bid for bid, _ in got} == {"Q0", "Q1"}, "max_builds is the most builds at once", got)
check(len({bid for bid, _ in sched.pick(q, slots=6)}) == 4, "with no max_builds: as many builds as fill the slots")
running_q = [build("Q0", st("q0", state="running")), build("Q1", st("q1", state="running"), st("q1b"))] + q[2:]
got = sched.pick(running_q, slots=6, max_builds=2)
check(got == [("Q1", "q1b")], "a build already running counts toward the limit and may still add steps", got)
line = sched.why_empty(running_q, slots=6, max_builds=2)
check(line is not None and "Brett's limit of 2 builds is reached" in line, "why_empty: the limit", line)

# --- why_empty: waits on a step, failed, nothing queued -------------------------------------------------------
w = build("W", st("s3", state="running"), st("s4", deps=["s3"]), st("s5", deps=["s3"]))
line = sched.why_empty([w], slots=6)
check(line is not None and "all wait on step s3" in line and line.startswith("5 slots empty"), "why_empty: waits on s3", line)
check("\n" not in (line or ""), "why_empty is one line")
fw = build("F", st("s3", state="failed"), st("s4", deps=["s3"]))
line = sched.why_empty([fw], slots=6)
check(line is not None and "s3, which failed" in line, "why_empty: waits on a failed step", line)
check(sched.why_empty([build("E", st("e1", state="running"), st("e2", state="done"))], slots=6) is None,
      "why_empty: None when nothing is queued")
check(sched.why_empty([], slots=6) is None, "why_empty: None with no builds")

# --- a restart in the middle ------------------------------------------------------------------------------------
mid = [build("A", st("a1", ["f/a1"], state="done"), st("a2", ["f/a2"], state="running"), st("a3", ["f/a3"], ["a1"]),
             st("a4", ["f/a4"], ["a2"])),
       build("B", st("b1", ["f/b1"], state="running"), st("b2", ["f/b2"]), st("b3", ["f/a2"]))]
first = sched.pick(mid, slots=6)
import json as _json
again = sched.pick(_json.loads(_json.dumps(mid)), slots=6)
check(first == again, "a restart in the middle (states read back) picks the same steps", (first, again))
check(("B", "b3") not in first and ("A", "a3") in first, "after a restart running steps still hold their files", first)

# --- a slot free with work ready is a failure (random states) ---------------------------------------------------
rng = random.Random(7)
bad = 0
for _ in range(400):
    bs = []
    for bi in range(rng.randint(1, 4)):
        steps = []
        for si in range(rng.randint(1, 6)):
            deps = [f"b{bi}s{d}" for d in range(si) if rng.random() < 0.3]
            steps.append(st(f"b{bi}s{si}", [f"f{rng.randint(0, 6)}"], deps, rng.randint(1, 20),
                            rng.choice(["waiting", "waiting", "running", "done"])))
        bs.append(build(f"b{bi}", *steps))
    slots = rng.randint(1, 8)
    mb = rng.choice([None, 1, 2])
    got = sched.pick(bs, slots=slots, max_builds=mb)
    running = sum(1 for b_ in bs for s in b_["steps"] if s["state"] == "running")
    if running + len(got) > max(slots, running):
        bad += 1
        continue
    left = max(0, slots - running - len(got))
    if left:
        # every ready step not picked must be held by a clash with another build or by the limit
        after = [dict(b_, steps=[dict(s, state="running") if (b_["id"], s["id"]) in got else s for s in b_["steps"]])
                 for b_ in bs]
        if sched.pick(after, slots=slots, max_builds=mb):
            bad += 1
        elif any(sched.ready(b_) for b_ in after) and sched.why_empty(after, slots=slots, max_builds=mb) is None:
            bad += 1
check(bad == 0, "400 random states: never over the slots, no slot free with startable work, an empty slot always says why", bad)

print(f"\n{passed} passed, {len(fails)} failed")
sys.exit(1 if fails else 0)
