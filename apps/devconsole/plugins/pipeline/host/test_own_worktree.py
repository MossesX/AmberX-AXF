"""No rounds on the host (Dec 30 2026): a step starts as soon as the plan says it can, each in a worktree of its own.

    python3 apps/devconsole/plugins/pipeline/host/test_own_worktree.py

The host's own pieces (run_step, collect, the driver's `advance`, split_next, together.py) on a scratch git repo with a
stand-in for the headless launcher and a stand-in Build Studio that keeps `noRounds` on the build's record. No console,
no GitHub, no model. Fails when:
- a build that starts is not reported with `noRounds: true`
- a step of a no-rounds build with more than one step does not get a worktree of its own, or its work is not brought
  into the build's branch when it ends (or its worktree is left behind)
- a slow step holds a step that does not need it (the second does not start while the first still runs), or a step
  starts before a step in its `after` list is finished
- two steps that list the same file do not both start
- a build with one step no longer works in the build's own worktree
- a build without `noRounds: true` no longer finishes the old way (rounds, the build's worktree for a step alone in
  its round)
- a failed step of a no-rounds build lets a new step start, or the build is reported failed while a step still runs
- the idle-slots look says anything about a no-rounds build
"""
from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

TMP = Path(tempfile.mkdtemp(prefix="pv-own-wt-"))
ORIGIN, SCR, HD, PV1 = TMP / "origin.git", TMP / "scratch", TMP / "headless", TMP / "pv1"
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
(SCR / "base.py").write_text("base\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)  # noqa: E702
HD.mkdir()
stub = HD / "stub.sh"
stub.write_text("""#!/usr/bin/env bash
# stand-in for deploy/claude-headless.sh: writes a file named after its run, waits until the test lets it end, writes the end line
name="$2"; echo "by $name" > "made-$name.txt"; echo "$name said: all fine" > "$6"; echo "$name" >> "$AXF_HEADLESS_DIR/launches"
t0=$SECONDS   # ends by itself when its test or its folder is gone, or after 15 minutes (a test killed outright)
while [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do
  { [ -d "$AXF_HEADLESS_DIR" ] && kill -0 "${STUB_OWNER_PID:-$$}" 2>/dev/null && [ $((SECONDS - t0)) -lt 900 ]; } || exit 0
  sleep 0.05
done
printf '{"event":"session-end","name":"%s","exit":0,"at":"%s"}\\n' "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
ghs = HD / "gh.sh"
ghs.write_text("#!/usr/bin/env bash\nexit 0\n")
stub.chmod(0o755); ghs.chmod(0o755)  # noqa: E702
os.environ.update(
    AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(stub), AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(ghs),
    AXF_PIPELINE_SPLITTER="off", AXF_PIPELINE_WORKERS="off", AXF_RULES_URL="off",
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t",
    STUB_OWNER_PID=str(os.getpid()), AXF_TEST_STANDIN_OF=str(TMP))


def end_standins() -> None:
    """End this test's stand-ins, and only those: every process carrying AXF_TEST_STANDIN_OF=<this run's own TMP>
    (never a real build, a session or another test). Run on the way out, however the test ends."""
    mark = f"AXF_TEST_STANDIN_OF={TMP}".encode()
    for _ in range(20):   # a stand-in may start a child between the scan and the kill: scan again until none is left
        pids = []
        for p in Path("/proc").glob("[0-9]*"):
            try:
                if int(p.name) != os.getpid() and mark in (p / "environ").read_bytes().split(b"\0"):
                    pids.append(int(p.name))
            except OSError:
                continue
        if not pids:
            break
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        time.sleep(0.05)


for _s in (signal.SIGTERM, signal.SIGHUP):   # SystemExit: the `finally` below ends the stand-ins (Ctrl-C does the same)
    signal.signal(_s, lambda n, _f: sys.exit(128 + n))

import host as pv  # noqa: E402
from host import driver, together  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


class Studio:
    """A stand-in Build Studio: the builds and their steps in memory, the step slots, and what was reported. It keeps
    `noRounds` on the build's record, where the host reads it."""

    def __init__(self, slots: int = 6):
        self.items: dict[str, dict] = {}
        self.groups: dict[str, list[list[str]]] = {}
        self.queue: list[dict] = []
        self.slots = slots
        self.reports: list[dict] = []

    def add(self, bid: str, steps: list[dict], groups: list[list[str]], no_rounds: bool, status: str = "building") -> dict:
        it = {"id": bid, "title": f"Build {bid}", "status": status, "steps": steps, "build": {}, **({"noRounds": True} if no_rounds else {})}
        self.items[bid], self.groups[bid] = it, groups
        return it

    def _used(self) -> int:
        return sum(1 for it in self.items.values() for st in it["steps"] if st.get("status") == "running")

    def next(self, limit: int = 1, lane: str = "live") -> list[dict]:
        return self.queue[:limit]

    def running(self, lane: str = "live") -> list[dict]:
        return [it for it in self.items.values() if it["status"] in ("splitting", "building")]

    def control(self, lane: str = "live") -> dict:
        used = self._used()
        return {"paused": False, "room": 1, "stepSlots": {"total": self.slots, "used": used, "free": self.slots - used}}

    def step_slots(self, item_id: str = "") -> dict:
        used = self._used()
        return {"total": self.slots, "used": used, "free": self.slots - used, "freeFor": self.slots - used}

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return self.groups.get(item_id) or [[st["id"] for st in self.items[item_id]["steps"]]]

    def report(self, rep: dict, by: str = "pipeline") -> dict:
        self.reports.append(rep)
        it = self.items.get(rep["id"]) or next(x for x in self.queue if x["id"] == rep["id"])
        self.items[it["id"]] = it
        if rep.get("status"):
            it["status"] = rep["status"]
        if rep.get("noRounds") is True:
            it["noRounds"] = True
        for sr in rep.get("steps") or []:
            st = next(x for x in it["steps"] if x["id"] == sr["id"])
            st.update({k: sr[k] for k in ("status", "result", "files", "after") if k in sr})
        return {"item": it}


def step(sid: str, after: list[str] | None = None, files: list[str] | None = None) -> dict:
    return {"id": sid, "title": f"Step {sid}", "text": "", "status": "todo", "after": after or [], "files": files or [],
            "brief": f"Do step {sid}.", "model": "opus",
            **({"filesFrom": "splitter"} if files else {})}   # a forecast, not a fence


def a_pass(bid: str, p=None) -> list[str]:
    did: list[str] = []
    driver.advance(p or NO_PR, S.items[bid], False, time.time(), did, {})
    return did


def let_end(bid: str, sid: str) -> None:
    name = together.run_base(bid, sid)
    (HD / f"go-{name}").write_text("")
    for _ in range(400):
        f = HD / "events.jsonl"
        if f.exists() and f'"name":"{name}"' in f.read_text():
            return
        time.sleep(0.05)
    raise RuntimeError(f"the stand-in run {name} never ended")


def status(bid: str) -> dict[str, str]:
    return {st["id"]: st["status"] for st in S.items[bid]["steps"]}



S = Studio()
pv.use_studio(S)
# the pieces as they are, but no PR is opened in the scratch repo (the build stops at all-done)
NO_PR = types.SimpleNamespace(collect=pv.collect, next_steps=pv.next_steps, run_step=pv.run_step, fail_blocked=pv.fail_blocked, open_pr=lambda bid: {})
own = lambda bid, sid: together.step_dir(bid, sid).is_dir()  # noqa: E731
bwt = together.build_dir

try:
    # ── a build that starts is marked ───────────────────────────────────────────────────────────────────────────────
    S.queue = [{"id": "p-new", "title": "Build p-new", "status": "queued", "build": {},
                "steps": [{"id": "q1", "title": "One", "text": "Change base.py", "status": "todo", "files": ["base.py"]}]}]
    r = pv.split_next()
    S.queue = []
    first = next((x for x in S.reports if x.get("status") == "splitting"), {})
    check(r.get("ok") and first.get("noRounds") is True and S.items["p-new"].get("noRounds") is True,
          "a build that starts is reported with noRounds: true, with the move to splitting", [r.get("ok"), r.get("refused"), first])
    S.items.pop("p-new")
    check(pv.no_rounds(pv._rule({"id": "x", "build": {"noRounds": True}})) and not pv.no_rounds(pv._rule({"id": "x", "build": {}}))
          and not pv.no_rounds(pv._rule({"id": "x", "build": {"noRounds": "true"}})),
          "the mark is read from the build's record or its `build` part, and only when it is true")

    # ── no rounds: every step of a build with more than one step gets its own worktree ──────────────────────────────
    # a is slow; b needs nothing; c needs b; d lists the same file as a. The groups are the worst case: every step alone
    A = "p-a"
    S.add(A, [step("a1", files=["x.py"]), step("b1"), step("c1", after=["b1"]), step("d1", files=["x.py"])], [["a1"], ["b1"], ["c1"], ["d1"]], True)
    a_pass(A)
    check(status(A) == {"a1": "running", "b1": "running", "c1": "todo", "d1": "running"},
          "no rounds: every step that needs no other starts in one pass, whatever round it was put in; the step that needs one waits", status(A))
    check(own(A, "a1") and own(A, "b1") and own(A, "d1") and not own(A, "c1"),
          "every step of a build with more than one step gets a worktree of its own", [p.name for p in (PV1 / "worktrees").iterdir()])
    check(status(A)["a1"] == status(A)["d1"] == "running", "two steps that list the same file both start", status(A))
    check(pv.idle_slots(A) is None, "the idle-slots look has nothing to say about a no-rounds build", pv.idle_slots(A))
    let_end(A, "b1")
    a_pass(A)
    check(status(A) == {"a1": "running", "b1": "done", "c1": "running", "d1": "running"},
          "a slow step does not hold a step that does not need it: the step after the finished one starts while the slow one still runs", status(A))
    made_b = f"made-{together.run_base(A, 'b1')}.txt"
    check((bwt(A) / made_b).is_file() and not own(A, "b1"), "a step that ended is brought into the build's branch and its own worktree is removed",
          sorted(p.name for p in bwt(A).iterdir()))
    check(own(A, "c1") and (together.step_dir(A, "c1") / made_b).is_file(),
          "a step that starts later gets its own worktree too, made on top of the work it needs", own(A, "c1"))
    for sid in ("d1", "c1", "a1"):
        let_end(A, sid)
    a_pass(A)
    made = sorted(p.name for p in bwt(A).glob("made-*.txt"))
    check(set(status(A).values()) == {"done"} and len(made) == 4 and not any(own(A, x) for x in ("a1", "b1", "c1", "d1")),
          "every step's work is in the build's branch at the end, and no step worktree is left", [status(A), made])
    check(pv.next_steps(A)["state"] == "all-done" and pv.next_steps(A)["noRounds"] is True, "the build is all done, by the no-rounds plan", pv.next_steps(A))
    S.items[A]["status"] = "testing"

    # ── a build with one step is unchanged: it works in the build's worktree ────────────────────────────────────────
    B = "p-b"
    S.add(B, [step("a2")], [["a2"]], True)
    a_pass(B)
    check(status(B) == {"a2": "running"} and bwt(B).is_dir() and not own(B, "a2"), "a build with one step works in the build's own worktree, as before",
          [status(B), [p.name for p in (PV1 / "worktrees").iterdir()]])
    let_end(B, "a2")
    a_pass(B)
    check(status(B) == {"a2": "done"} and (bwt(B) / f"made-{together.run_base(B, 'a2')}.txt").is_file(), "and is done there", status(B))
    S.items[B]["status"] = "testing"

    # ── a build without noRounds: true finishes the old way ─────────────────────────────────────────────────────────
    C = "p-c"
    S.add(C, [step("a3"), step("b3")], [["a3"], ["b3"]], False)
    a_pass(C)
    check(status(C) == {"a3": "running", "b3": "todo"}, "a build without noRounds: true still runs in rounds: the second round waits for the first", status(C))
    check(bwt(C).is_dir() and not own(C, "a3"), "and a step alone in its round still works in the build's worktree", [p.name for p in (PV1 / "worktrees").iterdir()])
    check(pv.next_steps(C)["noRounds"] is False and pv.next_steps(C)["group"] == 1, "its plan is the rounds plan", pv.next_steps(C))
    let_end(C, "a3")
    a_pass(C)
    check(status(C) == {"a3": "done", "b3": "running"} and not own(C, "b3"), "the next round starts once the first is over, in the build's worktree", status(C))
    let_end(C, "b3")
    a_pass(C)
    check(set(status(C).values()) == {"done"}, "and the build finishes", status(C))
    S.items[C]["status"] = "testing"
    check(together.apart({"steps": [{}, {}]}, ["a", "b"]) and not together.apart({"steps": [{}, {}]}, ["a"]) and together.apart({"steps": [{}, {}]}, ["a"], True)
          and not together.apart({"steps": [{}]}, ["a"], True),
          "where a step works: in rounds by its round, with no rounds by how many steps the build has")

    # ── the step slots still hold ───────────────────────────────────────────────────────────────────────────────────
    E = "p-e"
    S.slots = 2
    S.add(E, [step("a5"), step("b5"), step("c5")], [["a5", "b5", "c5"]], True)
    a_pass(E)
    check(status(E) == {"a5": "running", "b5": "running", "c5": "todo"}, "no more steps start than there are free step slots, in the plan's order", status(E))
    let_end(E, "a5")
    a_pass(E)
    check(status(E) == {"a5": "done", "b5": "running", "c5": "running"}, "the waiting step starts as soon as a slot is free, not when the others are over", status(E))
    for sid in ("b5", "c5"):
        let_end(E, sid)
    a_pass(E)
    S.items[E]["status"] = "testing"
    S.slots = 6

    # ── a failed step: no new step starts, the running ones finish, then the build is failed ────────────────────────
    F = "p-f"
    S.add(F, [step("a6"), step("b6"), step("c6")], [["a6"], ["b6"], ["c6"]], True)
    S.items[F]["steps"][0]["status"], S.items[F]["steps"][1]["status"] = "failed", "running"
    calls: list[str] = []
    spy = types.SimpleNamespace(collect=lambda bid: {}, next_steps=pv.next_steps, run_step=lambda *a, **k: calls.append("run") or {},
                                fail_blocked=lambda bid: calls.append("fail") or {"ok": True, "state": "failed"}, open_pr=lambda bid: {})
    a_pass(F, spy)
    check(calls == [], "no rounds: a failed step starts nothing new, and the build is not reported failed while a step still runs", calls)
    S.items[F]["steps"][1]["status"] = "done"
    a_pass(F, spy)
    check(calls == ["fail"], "once the running steps have ended the build is reported failed", calls)
    S.items[F].pop("noRounds")
    S.items[F]["steps"][1]["status"] = "running"
    S.groups[F] = [["a6", "b6"], ["c6"]]
    calls.clear()
    a_pass(F, spy)
    check(calls == ["fail"], "a build still in rounds is reported failed at once, as before", calls)
finally:
    for it in S.items.values():   # let every stand-in run that is still held end
        for st in it["steps"]:
            (HD / f"go-{together.run_base(it['id'], st['id'])}").write_text("")
    time.sleep(0.3)
    end_standins()
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_own_worktree.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
