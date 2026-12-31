"""The driver's loop: a slot is never empty while there is work (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_driver.py      (exit 1 on a failure)

host/driver.py with the real host/sched.py, host/build_stats.py and host/runner.py. Stand-ins: Build Studio (a small
one that keeps the step slots, like the real one refuses a start past them), the pieces (collect, run_step, open_pr …:
no git, no model) and a step's session (it ends when the stand-in clock reaches its end; that is the `session-end`
signal the watcher looks at). The clock is the test's: `driver.watch` runs on it, one second a tick, and a monitor
looks at every tick. Fails when:
1. six slots with two builds are not all filled at once, or the front build does not get its slot back
2. two builds that share a file start side by side on it; or two steps of ONE build that name the same file do not
   start at the same time (each in its own copy)
3. the step with the longest chain behind it does not go first
4. after a restart in the middle a step is started twice, or a running step is not found again
5. a slot is free for more than a minute while a step is ready (and the monitor itself misses it when the wake is off)
6. the next step does not start within seconds of one ending; three steps ending in the same minute lose one
7. a bring-in, a PR or a check is waited for before a step that could start is started
8. the state does not carry slotLine, speed and speedHistory, or the numbers are not build_stats' own
"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
os.environ["AXF_PIPELINE_WATCH"] = "off"   # no watcher process is started from a test
os.environ["AXF_PIPELINE_WAKE"] = os.path.join(os.environ.get("TMPDIR") or "/tmp", f"pv-test-driver-wake-{os.getpid()}")

from host import build_stats, driver, sched  # noqa: E402
from host.runner import plan_steps  # noqa: E402

fails = passed = 0
T0 = 1_800_000_000.0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")


class World:
    """The stand-in clock, Build Studio, the pieces and the step sessions, in one."""

    def __init__(self, slots: int = 6, cap: int = 2):
        self.now, self.slots, self.cap = T0, slots, cap
        self.builds: list[dict] = []     # running, queue order (the front build first)
        self.queue: list[dict] = []
        self.sessions: dict[str, float] = {}   # "build:step" -> when its session ends
        self.ends = 0                    # session-end lines so far (the watcher's signal)
        self.starts: list[tuple[float, str, str]] = []
        self.calls: list[str] = []
        self.take: dict[str, float] = {}   # "build:step" -> seconds the step's session takes (default 600)
        self.bring_in_s = 0.0            # how long a bring-in takes on the clock
        self.keeps_speed = False
        self.reports: list[dict] = []
        self.free_ready_s = 0.0          # the monitor: the longest a slot was free while a step was ready
        self.side_by_side: list[str] = []   # the monitor: two builds running on one file at the same second
        self.all_waits: list[dict] = []
        self._free_since: float | None = None

    # -- the build records, as Build Studio hands them out
    def build(self, bid: str, steps: list[tuple], status: str = "building") -> dict:
        b = {"id": bid, "title": bid.upper(), "status": status, "noRounds": True, "startedAt": iso(self.now), "statusAt": iso(self.now),
             "history": [{"at": iso(self.now), "from": "queued", "to": "building"}],
             "steps": [{"id": sid, "title": f"step {sid}", "status": "todo", "files": list(files), "after": list(after), "minutes": minutes,
                        "updatedAt": iso(self.now)} for sid, files, after, minutes in steps]}
        self.builds.append(b)
        return b

    def step(self, bid: str, sid: str) -> dict:
        return next(x for b in self.builds if b["id"] == bid for x in b["steps"] if x["id"] == sid)

    def used(self) -> int:
        return sum(1 for b in self.builds for x in b["steps"] if x["status"] == "running")

    # -- build-studio@1 (what the driver and the pieces call)
    def running(self) -> list[dict]:
        return [{**b, "steps": [dict(x) for x in b["steps"]]} for b in self.builds if b["status"] not in ("landed", "failed")]

    def queued(self) -> list[dict]:
        return list(self.queue)

    def next(self, limit: int = 1) -> list[dict]:
        return self.queue[:limit]

    def control(self) -> dict:
        active = len(self.running())
        return {"paused": False, "cap": self.cap, "active": active, "startable": 0, "room": 0,
                "stepSlots": {"total": self.slots, "used": self.used(), "free": self.slots - self.used()}}

    def parallel_groups(self, bid: str) -> list[list[str]]:
        return [[x["id"] for b in self.builds if b["id"] == bid for x in b["steps"]]]

    def report(self, r: dict, by: str = "") -> dict:
        self.reports.append(r)
        return {"ok": True}

    # -- the pieces
    def studio(self) -> "World":
        return self

    def next_steps(self, bid: str) -> dict:
        b = next(x for x in self.builds if x["id"] == bid)
        return {"ok": True, "id": bid, **plan_steps(self.parallel_groups(bid), b["steps"], b), "noRounds": True}

    def run_step(self, bid: str, sid: str) -> dict:
        self.calls.append(f"run-step {bid}:{sid}")
        x = self.step(bid, sid)
        if x["status"] != "todo":
            check(False, f"step {bid}:{sid} is started twice (it is {x['status']})")
            return {"ok": False, "id": bid, "state": "refused", "note": "started twice"}
        if self.used() >= self.slots:
            return {"ok": True, "id": bid, "step": sid, "state": "slots", "note": "every step slot is taken"}
        x.update(status="running", runAt=iso(self.now), updatedAt=iso(self.now))
        self.sessions[f"{bid}:{sid}"] = self.now + self.take.get(f"{bid}:{sid}", 600.0)
        self.starts.append((self.now, bid, sid))
        return {"ok": True, "id": bid, "step": sid, "state": "started", "note": "started"}

    def collect(self, bid: str) -> dict:
        self.calls.append(f"collect {bid}")
        done = []
        for key, end in sorted(self.sessions.items(), key=lambda kv: kv[1]):
            b, sid = key.split(":")
            if b == bid and end <= self.now and self.step(b, sid)["status"] == "running":
                self.tick(self.bring_in_s)   # the bring-in takes its time
                self.step(b, sid).update(status="done", updatedAt=iso(end), testMinutes=0)
                done.append({"step": sid, "status": "done", "exit": 0})
        return {"finished": done}

    def open_pr(self, bid: str) -> dict:
        self.calls.append(f"open-pr {bid}")
        self.tick(30)   # a push and a PR: slow
        b = next(x for x in self.builds if x["id"] == bid)
        b["history"].append({"at": iso(self.now), "from": "building", "to": "testing"})
        b.update(status="testing", statusAt=iso(self.now))
        return {"ok": True, "state": "opened"}

    def open_fix(self, b: dict):
        return None

    def check_ci(self, bid: str) -> dict:
        self.calls.append(f"check-ci {bid}")
        return {"ok": True, "state": "waiting"}

    def fail_blocked(self, bid: str) -> dict:
        return {"ok": True, "state": "failed"}

    def split_next(self) -> dict:
        return {}

    # -- the clock, the sessions' ends, the monitor
    def ready(self) -> list[tuple[str, str]]:
        """Steps that could start now, worked out here (not by the driver): due by the runner's own rule, and, for a
        build behind the front one, not on a file a running step of another build has."""
        out = []
        over = lambda b, x: x["status"] == "running" and self.sessions.get(f"{b['id']}:{x['id']}", self.now + 1) <= self.now  # noqa: E731
        view = {b["id"]: [{**x, "status": "done" if over(b, x) else x["status"]} for x in b["steps"]] for b in self.builds}
        for b in self.builds:
            if b["status"] != "building":
                continue
            busy = [f for o in self.builds if o["id"] != b["id"] for x in view[o["id"]] if x["status"] == "running" for f in x["files"]]
            for sid in plan_steps(self.parallel_groups(b["id"]), view[b["id"]], b)["run"]:
                if not set(self.step(b["id"], sid)["files"]) & set(busy):
                    out.append((b["id"], sid))
        return out

    def busy(self) -> int:
        """Sessions really going (a step whose session ended holds no slot any more, collected or not)."""
        return sum(1 for b in self.builds for x in b["steps"] if x["status"] == "running" and self.sessions.get(f"{b['id']}:{x['id']}", 0) > self.now)

    def tick(self, s: float = 1.0) -> None:
        end = self.now + s
        while self.now < end:
            self.now = min(end, self.now + 1.0)
            self.ends = sum(1 for e in self.sessions.values() if e <= self.now)
            on = [(b["id"], f) for b in self.builds for x in b["steps"] if x["status"] == "running" for f in x["files"]]
            self.side_by_side += [f for i, (b1, f) in enumerate(on) for b2, f2 in on[i + 1:] if b1 != b2 and f == f2]
            if self.busy() < self.slots and self.ready():
                self._free_since = self.now if self._free_since is None else self._free_since
                self.free_ready_s = max(self.free_ready_s, self.now - self._free_since)
            else:
                self._free_since = None

    def a_pass(self, why: str = "") -> dict:
        self.last_now = self.now
        self.last = driver.drive(self, now=self.now)
        self.all_waits += self.last["waits"]
        return self.last

    def run(self, seconds: float, wake: bool = True, every: float = driver.SAFETY_S) -> int:
        stop = self.now + seconds
        return driver.watch(self.a_pass, signals=(lambda: self.ends) if wake else (lambda: 0), every=every, poll=1.0,
                            clock=lambda: self.now, sleep=self.tick, until=lambda: self.now >= stop)

    def started(self, bid: str = "") -> list[str]:
        return [f"{b}:{s}" for _, b, s in self.starts if not bid or b == bid]


# 1. six slots with two builds ─────────────────────────────────────────────────────────────────────────────────────────
w = World()
w.build("a", [("a1", ["a/1.py"], [], 10), ("a2", ["a/2.py"], [], 10), ("a3", ["a/3.py"], [], 10), ("a4", ["a/4.py"], ["a1"], 10)])
w.build("b", [(f"b{n}", [f"b/{n}.py"], [], 10) for n in range(1, 6)])
out = w.a_pass()
check(w.used() == 6 and w.started("a") == ["a:a1", "a:a2", "a:a3"] and len(w.started("b")) == 3,
      "six slots, two builds: the front build's three ready steps and three of the next build's start in one pass", w.started())
check(w.starts[0][1] == "a", "the front build's steps are started first", w.starts[:1])
check(out["slotLine"] is None, "no slot is empty: no slot line", out["slotLine"])

# the front build gets its slot back: a1 and b1 end in the same second; a4 (front) is ready, b4 and b5 too
w.take.update({"a:a1": 100.0, "b:b1": 100.0})
w = World()
w.take.update({"a:a1": 100.0, "b:b1": 100.0})
w.build("a", [("a1", ["a/1.py"], [], 10), ("a2", ["a/2.py"], [], 10), ("a3", ["a/3.py"], [], 10), ("a4", ["a/4.py"], ["a1"], 10), ("a5", ["a/5.py"], ["a1"], 10)])
w.build("b", [(f"b{n}", [f"b/{n}.py"], [], 10) for n in range(1, 6)])
w.a_pass()
n0 = len(w.starts)
w.run(110)
after = [f"{b}:{s}" for _, b, s in w.starts[n0:]]
check(after == ["a:a4", "a:a5"], "the front build gets its slots back: two slots free, its two ready steps start, the next build's wait", after)
check(w.used() == 6 and w.free_ready_s <= 60, "and every slot is full again", [w.used(), w.free_ready_s])

# 6. within seconds of a step ending ───────────────────────────────────────────────────────────────────────────────────
ended_at = T0 + 100.0
late = max(t for t, b, s in w.starts[n0:]) - ended_at
check(0 <= late <= 5, f"the next step starts within seconds of one ending (it took {late:g} s)", w.starts[n0:])
slow = World()
slow.take["a:a1"] = 10.0
slow.build("a", [("a1", ["x.py"], [], 10), ("a2", ["y.py"], ["a1"], 10)])
slow.a_pass()
slow.run(400, wake=False)
gap = slow.starts[-1][0] - (T0 + 10.0)
check(slow.started() == ["a:a1", "a:a2"] and 5 < gap <= driver.SAFETY_S + 5, "without the wake the safety-net pass still starts it, within two minutes", gap)

# 5. a slot free for more than a minute with work ready is a failure ───────────────────────────────────────────────────
check(slow.free_ready_s > 60, "the monitor sees it: with the wake off a slot stays free for over a minute while a step is ready", slow.free_ready_s)
long = World()
for n, bid in enumerate(("a", "b")):
    steps = [(f"{bid}{i}", [f"{bid}/{i}.py"], [f"{bid}{i - 3}"] if i > 3 else [], 10) for i in range(1, 10)]
    long.build(bid, steps)
    long.take.update({f"{bid}:{bid}{i}": 60.0 + 37 * i + 11 * n for i in range(1, 10)})
long.a_pass()
long.run(3600)
check(all(x["status"] == "done" for b in long.builds for x in b["steps"]), "two builds of nine steps each run to the end", [[x["status"] for x in b["steps"]] for b in long.builds])
check(long.free_ready_s <= 60, f"no slot is free for more than a minute while a step is ready (the longest was {long.free_ready_s:g} s)", long.free_ready_s)
check(long.free_ready_s <= 5, "in fact never for more than a few seconds", long.free_ready_s)
check(len(long.starts) == 18 and len(set(long.started())) == 18, "every step started once", len(long.starts))

# 2. two builds that share a file; two steps of one build on one file ──────────────────────────────────────────────────
w = World()
w.take["a:a1"] = 100.0
w.build("a", [("a1", ["shared/x.py"], [], 10), ("a2", ["shared/x.py"], [], 10)])
w.build("b", [("b1", ["shared/x.py"], [], 10), ("b2", ["b/2.py"], [], 10)])
out = w.a_pass()
check(w.started() == ["a:a1", "a:a2", "b:b2"], "two steps of one build that name the same file start at the same time; the next build's step on that file does not", w.started())
check(isinstance(out["slotLine"], str) and "shared/x.py" in out["slotLine"] and "B" in out["slotLine"] and out["slotLine"].startswith("3 slots empty"),
      "the slot line says the next build shares the file with the running one", out["slotLine"])
w.take["a:a2"] = 100.0
w.sessions["a:a2"] = w.sessions["a:a1"]
w.run(130)
check(w.started()[3:] == ["b:b1"] and next(t for t, b, s in w.starts if s == "b1") - (T0 + 100) <= 5,
      "it starts once the front build's steps on that file are over", w.starts[3:])
check(not w.side_by_side and w.step("b", "b1")["status"] == "running", "the two builds were never side by side on it", w.side_by_side)

# 3. the longest chain behind goes first ───────────────────────────────────────────────────────────────────────────────
w = World(slots=1)
w.build("a", [("s1", ["1.py"], [], 10), ("s2", ["2.py"], [], 10), ("s3", ["3.py"], ["s2"], 30), ("s4", ["4.py"], ["s3"], 30)])
out = w.a_pass()
check(w.started() == ["a:s2"], "one slot: the step with the longest chain behind it goes first, not the plan's first", w.started())
check(out["slotLine"] is None, "a full slot: no line", out["slotLine"])

# 4. a restart in the middle ───────────────────────────────────────────────────────────────────────────────────────────
w = World()
w.take.update({"a:a1": 100.0})
w.build("a", [("a1", ["1.py"], [], 10), ("a2", ["2.py"], [], 10), ("a3", ["3.py"], ["a1"], 10)])
w.a_pass()
w.tick(100)   # a1 ends while no driver runs
import importlib  # noqa: E402
driver = importlib.reload(driver)   # a new process: nothing of the old one is left
out = w.a_pass()
check(w.started() == ["a:a1", "a:a2", "a:a3"] and w.step("a", "a1")["status"] == "done" and w.step("a", "a2")["status"] == "running",
      "after a restart the ended step is collected, the running one is found again (not started twice) and the next one starts", [w.started(), [x["status"] for x in w.builds[0]["steps"]]])
w.a_pass(), w.a_pass()
check(len(w.starts) == 3, "more passes start nothing twice", w.starts)

# three ending in the same minute: none is lost ────────────────────────────────────────────────────────────────────────
w = World()
w.take.update({"a:a1": 100.0, "a:a2": 120.0, "a:a3": 140.0})
w.build("a", [("a1", ["same.py"], [], 10), ("a2", ["same.py"], [], 10), ("a3", ["same.py"], [], 10), ("a4", ["4.py"], ["a1", "a2", "a3"], 10)])
w.a_pass()
w.run(160)
check([w.step("a", s)["status"] for s in ("a1", "a2", "a3", "a4")] == ["done", "done", "done", "running"]
      and w.starts[-1][0] - (T0 + 140) <= 5, "three steps on one file end in the same minute: each is collected, the step behind them starts", w.starts)

# 7. a bring-in, a PR or a check never holds a start ───────────────────────────────────────────────────────────────────
w = World()
w.take.update({"a:a1": 100.0, "b:b1": 100.0})
w.bring_in_s = 20.0
w.build("a", [("a1", ["1.py"], [], 10)])
w.build("b", [("b1", ["b1.py"], [], 10), ("b2", ["b2.py"], ["b1"], 10), ("b3", ["b3.py"], [], 10)])
w.builds[1]["steps"][2]["status"] = "todo"
w.slots = 2
w.a_pass()   # a1 and b1 run; b3 waits for a slot
w.tick(100)
w.calls.clear()
w.a_pass()
pr = w.calls.index("open-pr a") if "open-pr a" in w.calls else -1
first = next((i for i, c in enumerate(w.calls) if c.startswith("run-step")), -1)
check(pr > 0 and 0 <= first < pr and {"b:b2", "b:b3"} <= set(w.started()), "steps that can start are started before the PR is opened", w.calls)
t_b = max(t for t, b, s in w.starts if s in ("b2", "b3"))
check(t_b < next(datetime.fromisoformat(h["at"].replace("Z", "+00:00")).timestamp() for h in w.builds[0]["history"] if h["to"] == "testing"),
      "and they run before the PR is there", t_b)
# a step that is ready when the pass begins starts before anything is collected
w = World(slots=1)
w.take["a:a1"] = 50.0
w.bring_in_s = 30.0
w.build("a", [("a1", ["1.py"], [], 10)])
w.a_pass()
w.tick(50)
w.slots = 2
w.build("b", [("b1", ["b1.py"], [], 10)])
w.calls.clear()
w.a_pass()
check(w.calls[0] == "run-step b:b1" and w.calls.index("collect a") > 0, "a step that can start is started before a finished step is brought in", w.calls[:4])

# 8. the state: slotLine, speed, speedHistory ──────────────────────────────────────────────────────────────────────────
w = World()
w.keeps_speed = True
w.take.update({"a:a1": 600.0, "a:a2": 900.0})
w.build("a", [("a1", ["1.py"], [], 10), ("a2", ["2.py"], ["a1"], 10)])
w.queue.append({"id": "q", "title": "Next one", "steps": []})
out = w.a_pass()
check({"slotLine", "speed", "speedHistory", "builds", "waits"} <= set(out), "the state carries slotLine, speed and speedHistory", sorted(out))
check(isinstance(out["slotLine"], str) and out["slotLine"].startswith("5 slots empty: ") and "wait on step 1" in out["slotLine"],
      "five slots empty with a step waiting on another: the line says why, with the step's number", out["slotLine"])
w.run(1600)
out = w.a_pass()   # a quiet pass: nothing moves in it
rec = w.running()[0]
mine = build_stats.speed(rec, slots=6, now=w.last_now)
check(out["speed"]["a"] == mine and out["builds"][0]["speed"] == mine and mine["longestChain"] == ["a1", "a2"] and mine["longestChainMinutes"] == 25,
      "each build's speed is build_stats' own, worked out from its record (a chain of 10 + 15 minutes)", out["speed"])
check(out["speedHistory"] == [{"id": "a", "title": "A", "minutes": mine["minutes"], "slotsBusyAvg": mine["slotsBusyAvg"], "landed": False}],
      "speedHistory lists the builds, oldest first, in build_stats' shape", out["speedHistory"])
told = [r for r in w.reports if "speed" in r]
check(len(told) >= 2 and told[-1]["id"] == "a" and told[-1]["speed"]["longestChain"] == ["a1", "a2"], "a Build Studio that keeps speed is told when a step ends", [r.get("id") for r in w.reports])
w2 = World()
w2.build("a", [("a1", ["1.py"], [], 10)])
w2.a_pass()
check(not w2.reports, "one that does not is sent nothing new", w2.reports)
# a wait the driver saw is kept: a step ready for over a minute before it started
w = World(slots=1)
w.take.update({"a:a1": 300.0})
w.build("a", [("a1", ["1.py"], [], 10), ("a2", ["2.py"], [], 10)])
out = w.a_pass()
check(out["slotLine"] is None, "every slot busy while a step waits for one: no line (no slot is empty)", out["slotLine"])
w.run(310)
ws = [x for x in w.all_waits if x["kind"] == "step-waited" and x.get("step") == "a2"]
check(w.step("a", "a2")["status"] == "running" and len(ws) == 1 and 300 <= ws[0]["seconds"] <= 305 and ws[0]["since"] == iso(T0),
      "a step that was ready five minutes before a slot came free: the wait is kept with since when and how long", w.all_waits)
# paused and queue lines
w = World()
w.queue.append({"id": "q", "title": "Next one", "steps": []})
out = w.a_pass()
check(out["slotLine"] == "6 slots empty: Brett's limit of 2 builds is reached", "nothing runs, a build is queued and Build Studio hands none out: the line says so", out["slotLine"])
w.queue.clear()
check(w.a_pass()["slotLine"] is None, "nothing queued: no line", w.last["slotLine"])

# the wake signal and the watcher's loop ───────────────────────────────────────────────────────────────────────────────
before = driver.signals()
check(driver.wake("a put-in ended") and driver.signals() != before, "wake() changes the watcher's signal")
os.unlink(os.environ["AXF_PIPELINE_WAKE"])
clock = {"t": 0.0, "sig": 0}
ran: list[tuple[float, str]] = []


def nap(s: float) -> None:
    clock["t"] += s
    if clock["t"] == 30.0:
        clock["sig"] += 1


def one(why: str):
    ran.append((clock["t"], why))
    return "busy" if len(ran) == 1 else None


n = driver.watch(one, signals=lambda: clock["sig"], every=120, poll=1.0, clock=lambda: clock["t"], sleep=nap, until=lambda: clock["t"] >= 400)
check(ran[0] == (30.0, "woken") and ran[1][0] <= 32.0, "the watcher runs a pass the second a signal changes, and tries again at once when another pass held the lock", ran[:3])
check([w_ for _, w_ in ran[2:]] == ["safety net"] * (n - 2) and n == 5, "and the two-minute pass stays as the safety net", ran)
ran.clear()
check(driver.watch(lambda why: "off", signals=lambda: len(ran), every=1, poll=1.0, clock=lambda: clock["t"], sleep=nap, until=lambda: clock["t"] >= 900) == 1,
      "the watcher ends when the pipeline is off")
check(driver.ensure_watcher() is False, "no watcher process is started from a test")

print(f"test_driver: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
