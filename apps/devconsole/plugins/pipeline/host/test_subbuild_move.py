"""One failed try moves a step to a sub build, and the rest lands: the wiring, through the pipeline's own passes.

    python3 apps/devconsole/plugins/pipeline/host/test_subbuild_move.py

The real host code (`collect`, `next_steps`, `run_step`, `move_failed`, `fail_blocked`, `open_pr`, host/driver.py's
`advance`, host/jam.py, host/subbuild.py, host/together.py and drive.py's `tell`) on a scratch git repo with an origin.
Stood in for: Build Studio (a small object that keeps the builds, takes the list `moved` the way its store does: each
entry once, the sub build planned and waiting, never one of a sub build), the headless launcher (a script that
changes what its test says, ends with the exit its test says, and writes the launcher's end line) and gh (it answers
a PR number). No console, no GitHub, no model. Fails when:

- a failed step with nothing behind it does not leave alone at once, a later try of it starts in its build, a step
  that does not need it leaves too or is held back, or the build is reported failed
- a failed step with two steps behind it (one through the other) does not take both, with their full text, or one
  of them is started, waited for or counted as blocking
- a step that everything needs, or the only step, is moved out: it must keep its tries in its build, and the build
  fails only after the last one
- half-done work lands: anything the failed step changed (committed or not) is in the build's branch or its PR, or is
  not kept on the move's own branch; or a finished step whose tests are red without the failed one stays in the build
- the build waits for the sub build: it must open its PR with what is left while the sub build is not even queued
- the host queues, starts or reports anything for the sub build before Brett's word
- the move on the build's record is not the list `moved` with entries of exactly {subId, steps, failedStep, why,
  branch, texts, tries: [{n, did, stopped, next}]}
- Brett is told more or less than once per move (also when the pass is cut off and made again, and when Build
  Studio refused the report the first time), or the text does not say what goes on, what moved and why it failed
- a pass cut off anywhere in the middle of a move (a stop, a restart), or git failing in the middle, leaves the move
  half: the next pass must finish it, once
- the runs of a step that leaves are not stopped, or a run of another build is
- a build with `parentId` starts before the build it came from is over, does not start from main with the unfinished
  work, does not start its failed step on try 2 with the first failure in its brief, makes a sub build of its own
  when a try fails there, or does not fail with every try named after the last one

Every stand-in this test starts carries AXF_TEST_STANDIN_OF=<this run's own temp folder>; they are ended on the way
out however the test ends, and each ends by itself when this process or its folder is gone, or after 15 minutes. Only
this test's own stand-ins are ever ended: never a real build, a session, an app or another test.
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

TMP = Path(tempfile.mkdtemp(prefix="pv-sub-move-"))
ORIGIN, SCR, HD, PV1 = TMP / "origin.git", TMP / "scratch", TMP / "headless", TMP / "pv1"
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
(SCR / "base.py").write_text("base\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)  # noqa: E702
HD.mkdir()
stub = HD / "stub.sh"
stub.write_text("""#!/usr/bin/env bash
# stand-in for deploy/claude-headless.sh: does what its test wrote for this run (do-<name>, in the run's worktree), ends
# with the exit its test wrote (exit-<name>, else 0), and writes the launcher's end line. Held while hold-<name> is there
# and go-<name> is not; a held one ends by itself when its test or its folder is gone, or after 15 minutes.
name="$2"; cp "$4" "$AXF_HEADLESS_DIR/$name.brief"; echo "$name" >> "$AXF_HEADLESS_DIR/launches"
[ -f "$AXF_HEADLESS_DIR/do-$name" ] && . "$AXF_HEADLESS_DIR/do-$name" >/dev/null 2>&1
ex="$(cat "$AXF_HEADLESS_DIR/exit-$name" 2>/dev/null || echo 0)"
if [ "$ex" = 0 ]; then echo "$name said: all fine" > "$6"; else echo "$name said: the type check is red, exit $ex" > "$6"; fi
t0=$SECONDS
while [ -f "$AXF_HEADLESS_DIR/hold-$name" ] && [ ! -f "$AXF_HEADLESS_DIR/go-$name" ]; do
  { [ -d "$AXF_HEADLESS_DIR" ] && kill -0 "${STUB_OWNER_PID:-$$}" 2>/dev/null && [ $((SECONDS - t0)) -lt 900 ]; } || exit 0
  sleep 0.05
done
[ -d "$AXF_HEADLESS_DIR" ] || exit 0
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$AXF_HEADLESS_DIR/events.jsonl"
""")
holder = HD / "holder.sh"   # what a run's tmux session holds in the stop drill: ends the same three ways
holder.write_text("""#!/usr/bin/env bash
t0=$SECONDS
while [ -d "$AXF_HEADLESS_DIR" ] && kill -0 "$STUB_OWNER_PID" 2>/dev/null && [ $((SECONDS - t0)) -lt 900 ]; do sleep 0.1; done
""")
ghs = HD / "gh.sh"
ghs.write_text("""#!/usr/bin/env bash
# stand-in for gh: every PR its own number; nothing else is asked of it here
case "$1 $2" in
  "pr create") n="$(cat "$AXF_HEADLESS_DIR/gh-pr-n" 2>/dev/null || echo 10)"; n=$((n + 1)); echo "$n" > "$AXF_HEADLESS_DIR/gh-pr-n"; echo "https://github.com/o/r/pull/$n" ;;
  "pr list") echo "[]" ;;
  *) exit 0 ;;
esac
""")
for _f in (stub, holder, ghs):
    _f.chmod(0o755)
os.environ.update(
    AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_HEADLESS=str(stub), AXF_HEADLESS_DIR=str(HD), AXF_PIPELINE_GH=str(ghs),
    AXF_PIPELINE_SPLITTER="off", AXF_PIPELINE_WORKERS="off", AXF_RULES_URL="off",
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t",
    STUB_OWNER_PID=str(os.getpid()), AXF_TEST_STANDIN_OF=str(TMP))
SOCK = f"axf-submove-test-{os.getpid()}"   # a tmux server of this test's own: never the one the real runs live in


def end_standins() -> None:
    """End this test's stand-ins, and only those: every process carrying AXF_TEST_STANDIN_OF=<this run's own TMP>
    (never a real build, a session or another test), and this test's own tmux server. Run on the way out."""
    if shutil.which("tmux"):
        subprocess.run(["tmux", "-L", SOCK, "kill-server"], capture_output=True)
        try:   # and its socket file, so nothing of this test is left behind
            (Path(os.environ.get("TMUX_TMPDIR") or "/tmp") / f"tmux-{os.getuid()}" / SOCK).unlink()
        except OSError:
            pass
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
from host import driver, hang, jam, launcher, subbuild, together  # noqa: E402

hang.TMUX = ["tmux", "-L", SOCK]
_d = importlib.util.spec_from_file_location("pipeline_drive_for_moves", HERE.parent / "drive.py")
D = importlib.util.module_from_spec(_d)
_d.loader.exec_module(D)

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:1200]}" if detail != "" else ""))


RECORD_KEYS = ["subId", "steps", "failedStep", "why", "branch", "texts", "tries"]
TRY_KEYS = ["n", "did", "stopped", "next"]
IN_PIPELINE = ("splitting", "building", "testing", "fix-pr", "built", "landing")


class Refused(Exception):
    pass


class Studio:
    """A stand-in Build Studio: the builds and their steps in memory, the step slots, what was reported, and the list
    `moved` taken the way its store takes it (model.ts takeMoved): each entry once, the sub build made planned and
    waiting for Brett's word with `parentId` and `origin`, the parent's steps marked `movedTo`; an entry of a sub
    build is refused. Steps added later to an entry it has (the second look) go to that sub build while it waits."""

    def __init__(self, slots: int = 12):
        self.items: dict[str, dict] = {}
        self.groups: dict[str, list[list[str]]] = {}
        self.slots = slots
        self.reports: list[dict] = []
        self.refuse_moved = 0   # refuse this many reports that carry `moved` (Build Studio did not answer)

    def add(self, bid: str, steps: list[dict], **kw) -> dict:
        it = {"id": bid, "title": f"Build {bid}", "status": "building", "steps": steps, "build": {}, "noRounds": True, **kw}
        self.items[bid], self.groups[bid] = it, [[st["id"]] for st in steps]
        return it

    def _used(self) -> int:
        return sum(1 for it in self.items.values() for st in it["steps"] if st.get("status") == "running")

    def next(self, limit: int = 1, lane: str = "live") -> list[dict]:
        return []

    def running(self, lane: str = "live") -> list[dict]:
        return [it for it in self.items.values() if it["status"] in IN_PIPELINE]

    def control(self, lane: str = "live") -> dict:
        used = self._used()
        return {"paused": False, "room": 0, "startable": 0, "stepSlots": {"total": self.slots, "used": used, "free": self.slots - used}}

    def step_slots(self, item_id: str = "") -> dict:
        used = self._used()
        return {"total": self.slots, "used": used, "free": self.slots - used, "freeFor": self.slots - used}

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return self.groups[item_id]

    def report(self, rep: dict, by: str = "pipeline") -> dict:
        if rep.get("moved") and self.refuse_moved:
            self.refuse_moved -= 1
            raise Refused("Build Studio did not answer")
        it = self.items[rep["id"]]
        if rep.get("moved") and it.get("parentId") and any(m["subId"] not in self.items for m in rep["moved"]):
            raise Refused("it is a sub build itself, and a sub build never makes a sub build")
        self.reports.append(json.loads(json.dumps(rep)))
        if rep.get("status"):
            it["status"] = rep["status"]
        if rep.get("note"):
            it["note"] = rep["note"]
        if isinstance(rep.get("pr"), dict):
            it["build"]["pr"] = rep["pr"]
        for sr in rep.get("steps") or []:
            st = next(x for x in it["steps"] if x["id"] == sr["id"])
            st.update({k: sr[k] for k in ("status", "result", "files", "after", "tries") if k in sr})
        for m in rep.get("moved") or []:
            mine = [st for st in it["steps"] if st["id"] in m["steps"] and not st.get("movedTo")]
            if not mine:
                continue   # taken before: nothing changes
            for st in mine:
                st["movedTo"] = m["subId"]
            fresh = [{**{k: v for k, v in st.items() if k not in ("movedTo", "result", "tries", "status")}, "status": "todo",
                      "text": m["texts"].get(st["id"], st.get("text", "")), "after": [a for a in st.get("after") or [] if a in m["steps"]]} for st in mine]
            sub = self.items.get(m["subId"])
            if sub is None:
                self.items[m["subId"]] = {"id": m["subId"], "title": f"{it['title']}: {mine[0]['title']}", "status": "planned", "build": {}, "subWaiting": True,
                                          "parentId": it["id"], "origin": {k: m[k] for k in ("failedStep", "why", "branch", "tries")}, "steps": fresh}
            else:
                sub["steps"] += fresh
            self.groups[m["subId"]] = [[st["id"]] for st in self.items[m["subId"]]["steps"]]
        return {"item": it}

    def word(self, sub: str) -> None:
        """Brett's word for a sub build (Build Studio's `sub-build.queue`), and the take from the queue: building."""
        self.items[sub].update(status="building", noRounds=True, subWaiting=False)


def step(sid: str, after: list[str] | None = None, title: str = "") -> dict:
    return {"id": sid, "title": title or f"Part {sid}", "text": f"Do part {sid}, all of it.\nSecond line of {sid}.", "status": "todo", "after": after or [],
            "files": [f"{sid}.py"], "filesFrom": "splitter", "brief": f"Do step {sid}.\n\nDone means:\n1. {sid}.py is there.", "model": "opus"}


def name_of(bid: str, sid: str, stage: str = "t1") -> str:
    return jam.run_name(together.run_base(bid, sid), stage)


def will(bid: str, sid: str, do: str = "", code: int = 0, stage: str = "t1", hold: bool = False) -> str:
    """What a step's run (of one stage) does when it is started: the shell lines it runs in its worktree, its exit,
    and whether it is held until `go`."""
    n = name_of(bid, sid, stage)
    (HD / f"do-{n}").write_text(do + "\n")
    (HD / f"exit-{n}").write_text(f"{code}\n")
    if hold:
        (HD / f"hold-{n}").write_text("")
    return n


def go(bid: str, sid: str, stage: str = "t1") -> None:
    (HD / f"go-{name_of(bid, sid, stage)}").write_text("")


def ended(bid: str, sid: str, stage: str = "t1", n: int = 1) -> bool:
    name = name_of(bid, sid, stage)
    for _ in range(400):
        f = HD / "events.jsonl"
        if f.exists() and f.read_text().count(f'"name":"{name}"') >= n:
            time.sleep(0.02)
            return True
        time.sleep(0.05)
    return False


def launches() -> list[str]:
    f = HD / "launches"
    return f.read_text().split() if f.exists() else []


def started(name: str) -> bool:
    """Whether a run of this name was started (the stand-in writes its name down as its first line)."""
    for _ in range(200):
        if name in launches() and (HD / f"{name}.brief").exists():
            return True
        time.sleep(0.05)
    return False


EVENTS: list[dict] = []   # every event of every pass, as drive.py gets them


def a_pass(bid: str) -> dict:
    """One pass of the driver over one build, with the real pieces. → {did, stuck, events} of this pass."""
    did: list[str] = []
    stuck: dict[str, dict] = {}
    events: list[dict] = []
    try:
        driver.advance(pv, S.items[bid], False, time.time(), did, stuck, events)
    finally:
        EVENTS.extend(events)
    return {"did": did, "stuck": stuck, "events": events}


def passes(bid: str, until, n: int = 10) -> bool:
    for _ in range(n):
        a_pass(bid)
        if until():
            return True
        time.sleep(0.1)
    return False


def status(bid: str) -> dict[str, str]:
    return {st["id"]: st["status"] for st in S.items[bid]["steps"]}


def st_of(bid: str, sid: str) -> dict:
    return next(st for st in S.items[bid]["steps"] if st["id"] == sid)


def moved_of(bid: str) -> list[dict]:
    """The list `moved` as Build Studio last got it for a build."""
    return next((r["moved"] for r in reversed(S.reports) if r["id"] == bid and r.get("moved")), [])


def files_at(rev: str) -> set[str]:
    return set(sh("ls-tree", "-r", "--name-only", rev, cwd=SCR).splitlines())


def has_ref(ref: str) -> bool:
    return subprocess.run(["git", "-C", str(SCR), "rev-parse", "-q", "--verify", ref], capture_output=True).returncode == 0


def told(sub: str = "") -> list[dict]:
    return [e for e in EVENTS if e["kind"] == "moved" and (not sub or e.get("sub") == sub)]


class Teller:
    """drive.py's alerts, kept the way the plugin keeps them: one row per key; new = Brett is told."""

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.said: list[str] = []

    def open(self) -> dict:
        return dict(self.rows)

    def alert(self, severity: str, key: str, title: str, body: str, meta=None, phone: bool = False) -> None:
        if key not in self.rows:
            self.said.append(key)
        self.rows[key] = {"key": key, "severity": severity, "title": title, "body": body, "phone": phone}

    def resolve(self, keys: list[str]) -> None:
        for k in keys:
            self.rows.pop(k, None)

    def other_way(self, title: str, body: str) -> str:
        return ""


class Cut(BaseException):
    """The pass is cut off here, as a stop or a restart of the host would (nothing catches it on the way out)."""


def cut_at(point: str, nth: int, fn) -> bool:
    """Run `fn` and cut it off the `nth` time the move passes `point`. → whether it was reached."""
    seen = {"n": 0}

    def hook(name: str) -> None:
        if name == point:
            seen["n"] += 1
            if seen["n"] == nth:
                subbuild.HOOK = None
                raise Cut(name)
    subbuild.HOOK = hook
    try:
        fn()
        return False
    except Cut:
        return True
    finally:
        subbuild.HOOK = None


S = Studio()
pv.use_studio(S)
bwt = together.build_dir
own = lambda bid, sid: together.step_dir(bid, sid).is_dir()  # noqa: E731
HALF = 'echo "half done by $name" > {f}'
WHY = "the type check is red"

try:
    # ── 1. a failed step with nothing behind it ─────────────────────────────────────────────────────────────────────
    A = "p-one"
    S.add(A, [step("a1"), step("f1", title="The title bar"), step("d1")])
    will(A, "a1", "echo a > a1.py", hold=True)
    will(A, "f1", HALF.format(f="f1.py") + "; echo stray > stray1.txt", code=1)
    will(A, "d1", "echo d > d1.py", hold=True)
    a_pass(A)
    check(status(A) == {"a1": "running", "f1": "running", "d1": "running"} and ended(A, "f1"), "(three steps start side by side; one ends with exit 1)", status(A))
    p = a_pass(A)
    sub1 = f"sub1-{A}"
    rec = (moved_of(A) or [{}])[0]
    check(st_of(A, "f1").get("movedTo") == sub1 and status(A) == {"a1": "running", "f1": "skipped", "d1": "running"} and rec.get("steps") == ["f1"],
          "nothing behind it: after one failed try the step leaves alone, at once; the steps that do not need it go on", [status(A), rec.get("steps"), p["did"]])
    check(list(rec) == RECORD_KEYS and rec["subId"] == sub1 and rec["failedStep"] == "f1" and rec["branch"] == f"claude/pv1-{sub1}-kept" and rec["branch"] != f"claude/pv1-{A}"
          and rec["texts"] == {"f1": "Do part f1, all of it.\nSecond line of f1."} and len(rec["tries"]) == 1 and list(rec["tries"][0]) == TRY_KEYS
          and rec["tries"][0]["n"] == 1 and "exit 1" in rec["tries"][0]["stopped"] and "try 2 of 3" in rec["tries"][0]["next"] and "exit 1" in rec["why"],
          "the move is on the build's record as the list `moved`, one entry, in exactly the shape Build Studio reads", rec)
    check(name_of(A, "f1", "t2") not in launches() and not has_ref(jam.ref("f1", "t2")) and not has_ref(launcher.start_ref("f1")),
          "no later try of it starts in this build, and none of its markers is left for the sub build's runs to be read as", launches())
    check(not own(A, "f1") and "f1.py" not in files_at(f"claude/pv1-{A}") and not (bwt(A) / "f1.py").exists() and not (bwt(A) / "stray1.txt").exists()
          and {"f1.py", "stray1.txt"} <= files_at(rec["branch"]),
          "half-done work does not land: what the failed step changed (uncommitted) is out of the build and kept on the move's own branch",
          [sorted(files_at(f"claude/pv1-{A}")), sorted(files_at(rec["branch"]))])
    t1 = told(sub1)
    check(len(t1) == 1 and t1[0]["id"] == A and "Goes on: 2 steps (Part a1; Part d1)" in t1[0]["note"] and f"Moved to a sub build ({sub1}): The title bar, which failed" in t1[0]["note"]
          and "Why it failed:" in t1[0]["note"] and "exit 1" in t1[0]["note"] and "waits for your word" in t1[0]["note"],
          "Brett is told once: what goes on, what moved, and why it failed", t1)
    check(not p["stuck"] and S.items[A]["status"] == "building" and not any(e["kind"] == "failed" for e in EVENTS),
          "the build is not stuck and not reported failed", p)
    plan = pv.next_steps(A)
    check(plan["state"] == "wait" and plan.get("moved") == ["f1"] and not plan["failed"] and plan["running"] == ["a1", "d1"],
          "the runner plan does not wait for the step that left, start it, or count it as blocking", plan)
    check(S.items[sub1]["status"] == "planned" and S.items[sub1]["parentId"] == A and S.items[sub1]["subWaiting"] is True
          and not any(r["id"] == sub1 for r in S.reports) and not any(sub1 in n for n in launches()),
          "the sub build waits for Brett's word: the host does not queue it, start it or report anything for it", S.items[sub1])
    a_pass(A); a_pass(A)  # noqa: E702
    check(len(told(sub1)) == 1 and len([r for r in S.reports if r["id"] == A and r.get("moved")]) == 1,
          "later passes tell neither him nor Build Studio again", [len(told(sub1)), len([r for r in S.reports if r.get("moved")])])
    go(A, "a1"); go(A, "d1")  # noqa: E702
    check(ended(A, "a1") and ended(A, "d1") and passes(A, lambda: S.items[A]["status"] == "testing", 4),
          "the rest lands without waiting for the sub build: its steps end, the PR is opened and the build goes to CI", [status(A), S.items[A]["status"]])
    sh("fetch", "-q", "origin", cwd=SCR)
    on_pr = files_at(f"origin/claude/pv1-{A}")
    check({"a1.py", "d1.py"} <= on_pr and not {"f1.py", "stray1.txt"} & on_pr and S.items[sub1]["status"] == "planned" and isinstance(S.items[A]["build"]["pr"]["number"], int),
          "the PR holds what is left and nothing of the failed step, while the sub build is not even queued", [sorted(on_pr), S.items[sub1]["status"]])
    t = Teller()
    for _ in range(3):   # drive.py, every pass: the same events again must not say it again
        D.tell(t, {"events": EVENTS})
    check(t.said.count(f"pipeline:moved:{sub1}") == 1 and t.rows[f"pipeline:moved:{sub1}"]["severity"] == "warning" and t.rows[f"pipeline:moved:{sub1}"]["phone"] is True
          and not any(k.startswith("pipeline:failed:") for k in t.rows),
          "drive.py tells him once per sub build (one alert under the sub build's id, one phone notice), and never says the pipeline gave up", t.said)

    # ── 2. a failed step with two steps behind it (one through the other) ───────────────────────────────────────────
    B = "p-two"
    S.add(B, [step("f2", title="The schema"), step("c2", after=["f2"]), step("e2", after=["c2"]), step("a2")])
    will(B, "f2", "echo half > f2.py; git add -A; git commit -qm wip", code=1)
    will(B, "a2", "echo a > a2.py", hold=True)
    a_pass(B)
    check(status(B) == {"f2": "running", "c2": "todo", "e2": "todo", "a2": "running"} and ended(B, "f2"), "(the step two others need starts, with one that needs nothing)", status(B))
    p = a_pass(B)
    sub2 = f"sub1-{B}"
    rec = (moved_of(B) or [{}])[0]
    check(rec.get("steps") == ["f2", "c2", "e2"] and all(st_of(B, x).get("movedTo") == sub2 for x in ("f2", "c2", "e2")) and status(B)["a2"] == "running",
          "two steps behind it: the step and both steps that need it (one through the other) leave together; the other goes on", [rec.get("steps"), status(B)])
    check(rec.get("texts") == {x: f"Do part {x}, all of it.\nSecond line of {x}." for x in ("f2", "c2", "e2")} and list(rec) == RECORD_KEYS,
          "the record carries the full text of every step that left", rec.get("texts"))
    check(not any(name_of(B, x) in launches() for x in ("c2", "e2")) and pv.next_steps(B)["state"] == "wait" and pv.next_steps(B)["run"] == [],
          "the steps behind it are never started in this build, nor waited for", [launches(), pv.next_steps(B)])
    check("f2.py" in files_at(rec["branch"]) and "f2.py" not in files_at(f"claude/pv1-{B}") and len(told(sub2)) == 1
          and "and 2 steps that need it (Part c2; Part e2)" in told(sub2)[0]["note"] and "Goes on: 1 step (Part a2)" in told(sub2)[0]["note"],
          "its committed half-done work is on the kept branch only, and Brett is told once, with the steps that went with it", told(sub2))
    check([st["id"] for st in S.items[sub2]["steps"]] == ["f2", "c2", "e2"] and [st["after"] for st in S.items[sub2]["steps"]] == [[], ["f2"], ["c2"]]
          and S.items[sub2]["origin"]["branch"] == rec["branch"] and S.items[sub2]["status"] == "planned",
          "Build Studio makes one sub build from the entry, with the three steps, waiting", S.items[sub2])
    go(B, "a2")
    check(ended(B, "a2") and passes(B, lambda: S.items[B]["status"] == "testing", 4) and S.items[sub2]["status"] == "planned",
          "and the step that is left goes to its PR by itself", S.items[B]["status"])

    # ── 3. a step that everything needs; the only step ──────────────────────────────────────────────────────────────
    C = "p-all"
    S.add(C, [step("f3"), step("c3", after=["f3"])])
    for stg in jam.STAGES:
        will(C, "f3", "echo half > f3.py", code=1, stage=stg)
    a_pass(C)
    ended(C, "f3")
    p = a_pass(C)
    check(not moved_of(C) and not st_of(C, "f3").get("movedTo") and status(C) == {"f3": "running", "c3": "todo"} and started(name_of(C, "f3", "t2"))
          and "try 2 of 3" in st_of(C, "f3")["result"] and not told(f"sub1-{C}") and f"sub1-{C}" not in S.items,
          "one that everything needs: nothing is left to land, so it is not moved; it keeps its tries in its build (try 2 starts there)", [status(C), st_of(C, "f3").get("result"), launches()[-2:]])
    for stg in jam.STAGES[1:]:
        ended(C, "f3", stg)
        p = a_pass(C)
    check(S.items[C]["status"] == "failed" and st_of(C, "f3")["status"] == "failed" and [e["kind"] for e in EVENTS if e["id"] == C] == ["failed"]
          and all(name_of(C, "f3", stg) in launches() for stg in jam.STAGES) and not moved_of(C) and name_of(C, "c3") not in launches(),
          "only after the last try (three tries, the fix run and the run after it) the build fails, as before; nothing moved", [S.items[C]["status"], st_of(C, "f3").get("result"), p["did"]])
    O = "p-only"
    S.add(O, [step("f0")])
    will(O, "f0", "echo half > f0.py", code=1)
    will(O, "f0", "echo whole > f0.py", stage="t2", hold=True)
    a_pass(O)
    ended(O, "f0")
    a_pass(O)
    check(not moved_of(O) and status(O) == {"f0": "running"} and started(name_of(O, "f0", "t2")) and f"sub1-{O}" not in S.items,
          "the only step of a build is not moved either: its next try starts in its build", [status(O), launches()[-2:]])
    go(O, "f0", "t2")
    ended(O, "f0", "t2")

    # ── 4. half-done work that must not land: a finished step that needs the failed one after all ───────────────────
    H = "p-half"
    S.add(H, [step("a4"), step("f4", title="The grid"), step("c4", title="The grid's footer")])
    will(H, "a4", "echo a > a4.py", hold=True)
    will(H, "f4", "echo half > f4.py; git add -A; git commit -qm wip; echo more > f4b.py", code=1)
    will(H, "c4", "echo c > c4.py; printf 'import os, sys\\nsys.exit(0 if os.path.exists(\"f4.py\") else 1)\\n' > test_c4.py", hold=True)
    a_pass(H)
    ended(H, "f4")
    a_pass(H)
    subh = f"sub1-{H}"
    check((moved_of(H) or [{}])[0].get("steps") == ["f4"] and status(H) == {"a4": "running", "f4": "skipped", "c4": "running"}, "(the failed step leaves alone: no step says it needs it)", status(H))
    go(H, "c4"); ended(H, "c4"); a_pass(H)  # noqa: E702
    check(status(H)["c4"] == "done" and "test_c4.py" in files_at(f"claude/pv1-{H}") and sorted(st_of(H, "c4").get("files") or []) == ["c4.py", "test_c4.py"],
          "(a step that did not say it needs it finishes and is brought into the build, with its own test)", [status(H), st_of(H, "c4").get("files")])
    go(H, "a4"); ended(H, "a4")  # noqa: E702
    p = a_pass(H)   # every step that stayed is done: before the PR, the tests run on what is left
    rec = (moved_of(H) or [{}])[0]
    left_now = files_at(f"claude/pv1-{H}")
    check(rec.get("steps") == ["f4", "c4"] and st_of(H, "c4").get("movedTo") == subh and S.items[H]["status"] == "building" and not S.items[H]["build"].get("pr"),
          "the tests run on what is left before the PR: a finished step whose tests are red without the failed one moves too, into the same entry", [rec.get("steps"), p["did"], S.items[H]["status"]])
    check(not {"c4.py", "test_c4.py", "f4.py", "f4b.py"} & left_now and "a4.py" in left_now and {"c4.py", "test_c4.py", "f4.py", "f4b.py"} <= files_at(rec["branch"])
          and sh("status", "--porcelain", cwd=bwt(H)) == "",
          "its work is taken out of the build and added to the kept branch: nothing half done is left to land", [sorted(left_now), sorted(files_at(rec["branch"]))])
    check([st["id"] for st in S.items[subh]["steps"]] == ["f4", "c4"] and len([k for k in S.items if k.endswith(H) and k != H]) == 1 and list(rec) == RECORD_KEYS
          and rec["texts"].get("c4") == "Do part c4, all of it.\nSecond line of c4.",
          "it joins the same sub build, with its full text (no second sub build)", S.items[subh]["steps"])
    check(passes(H, lambda: S.items[H]["status"] == "testing", 4), "then the PR is opened for what is left", [S.items[H]["status"], S.items[H].get("note")])
    sh("fetch", "-q", "origin", cwd=SCR)
    on_pr = files_at(f"origin/claude/pv1-{H}")
    t = Teller()
    D.tell(t, {"events": EVENTS}); D.tell(t, {"events": EVENTS})  # noqa: E702
    check("a4.py" in on_pr and not {"c4.py", "test_c4.py", "f4.py", "f4b.py"} & on_pr and t.said.count(f"pipeline:moved:{subh}") == 1
          and "The grid's footer" in t.rows[f"pipeline:moved:{subh}"]["body"],
          "the PR holds only the step that works without it; Brett was told once for this sub build, and its alert names both steps", [sorted(on_pr), t.said])

    # ── 5. a stop or restart in the middle of the move ──────────────────────────────────────────────────────────────
    cuts = [("journal:start", 1), ("journal:kept", 1), ("out:f5{n}", 1), ("journal:out", 1), ("journal:done", 1), ("journal:done", 2), ("journal:closed", 1)]
    for i, (point, nth) in enumerate(cuts):
        R = f"p-cut{i}"
        f, a = f"f5{i}", f"a5{i}"
        S.add(R, [step(a), step(f)])
        will(R, a, f"echo a > {a}.py", hold=True)
        will(R, f, f"echo half > {f}.py", code=1)
        a_pass(R)
        ended(R, f)
        n_ev = len(EVENTS)
        hit = cut_at(point.format(n=i), nth, lambda: a_pass(R))  # noqa: B023
        subr = f"sub1-{R}"
        p = a_pass(R)   # the host is back: the next pass
        a_pass(R)
        rec = (moved_of(R) or [{}])[0]
        whole = (hit and rec.get("steps") == [f] and st_of(R, f).get("movedTo") == subr and status(R) == {a: "running", f: "skipped"}
                 and f"{f}.py" in files_at(rec.get("branch") or "HEAD") and f"{f}.py" not in files_at(f"claude/pv1-{R}") and not own(R, f)
                 and not has_ref(subbuild.journal_ref(R)) and not p["stuck"] and name_of(R, f, "t2") not in launches())
        check(whole, f"a pass cut off at {point.format(n=i)} (#{nth}): the next pass finishes the move, whole, never half", [hit, rec.get("steps"), status(R), p])
        t = Teller()
        D.tell(t, {"events": EVENTS[n_ev:]}); D.tell(t, {"events": EVENTS[n_ev:]})  # noqa: E702
        check(len(S.items[subr]["steps"]) == 1 and len([k for k in S.items if k.endswith(R) and k != R]) == 1 and t.said.count(f"pipeline:moved:{subr}") == 1,
              f"cut off at {point.format(n=i)} (#{nth}): one sub build, and Brett is told once, also after the restart", [t.said, len(told(subr))])
        go(R, a)
    # git fails in the middle (not a stop): the move is held, said, and finished by the next pass
    G = "p-git"
    S.add(G, [step("a6"), step("f6")])
    will(G, "a6", "echo a > a6.py", hold=True)
    will(G, "f6", "echo half > f6.py", code=1)
    a_pass(G)
    ended(G, "f6")

    def git_fails(name: str) -> None:
        if name == "out:f6":
            subbuild.HOOK = None
            raise RuntimeError("git worktree remove failed: the folder is busy")
    subbuild.HOOK = git_fails
    p = a_pass(G)
    subbuild.HOOK = None
    check(bool(p["stuck"]) and "could not be finished yet" in json.dumps(p["stuck"]) and has_ref(subbuild.journal_ref(G)) and not moved_of(G) and S.items[G]["status"] == "building"
          and name_of(G, "f6", "t2") not in launches(),
          "git failing in the middle of a move: the build says so and holds, nothing is reported half, no try is started", p)
    p = a_pass(G)
    check((moved_of(G) or [{}])[0].get("steps") == ["f6"] and not has_ref(subbuild.journal_ref(G)) and not p["stuck"] and len(told(f"sub1-{G}")) == 1 and not own(G, "f6"),
          "the next pass finishes it, and Brett is told once", [moved_of(G), p])
    go(G, "a6")
    # Build Studio does not take the report the first time: it is told again, and only once there
    N = "p-deaf"
    S.add(N, [step("a7"), step("f7")])
    will(N, "a7", "echo a > a7.py", hold=True)
    will(N, "f7", "echo half > f7.py", code=1)
    a_pass(N)
    ended(N, "f7")
    S.refuse_moved = 1
    p = a_pass(N)
    check(not moved_of(N) and "Build Studio did not take the move" in json.dumps(p["stuck"]) and name_of(N, "f7", "t2") not in launches() and pv.next_steps(N).get("moved") == ["f7"],
          "a move Build Studio did not take is held and said; the step that left is still not started, retried or waited for", p)
    p = a_pass(N)
    a_pass(N)
    t = Teller()
    D.tell(t, {"events": EVENTS}); D.tell(t, {"events": EVENTS})  # noqa: E702
    check(len([r for r in S.reports if r["id"] == N and r.get("moved")]) == 1 and st_of(N, "f7").get("movedTo") == f"sub1-{N}" and not p["stuck"]
          and t.said.count(f"pipeline:moved:sub1-{N}") == 1,
          "the next pass tells it again, Build Studio takes it once, and Brett still hears it once", [len(told(f"sub1-{N}")), t.said.count(f"pipeline:moved:sub1-{N}")])
    go(N, "a7")

    # ── 6. a failed step nobody collected (stopped by hand): it leaves the same way, and its runs are stopped ───────
    K = "p-stop"
    S.add(K, [step("a8"), step("f8")])
    will(K, "a8", "echo a > a8.py", hold=True)
    will(K, "f8", "echo half > f8.py", hold=True)
    a_pass(K)
    for _ in range(100):
        if name_of(K, "f8") in launches() and (together.step_dir(K, "f8") / "f8.py").exists():
            break
        time.sleep(0.05)
    have_tmux = bool(shutil.which("tmux"))
    if have_tmux:   # the run's session, as the launcher makes it, and one of another build beside it
        for ses in (f"axf-{name_of(K, 'f8')}", "axf-pv1-p-other-x9"):
            subprocess.run(["tmux", "-L", SOCK, "new-session", "-d", "-s", ses, f"exec bash {holder}"], check=True, capture_output=True)
        pid = (hang._tmux("list-panes", "-s", "-t", f"=axf-{name_of(K, 'f8')}", "-F", "#{pane_pid}") or "0").split()[0]
    st_of(K, "f8").update(status="failed", result="stopped by hand by Brett")   # Build Studio's Stop: the step is failed, no run of it was read
    p = a_pass(K)
    rec = (moved_of(K) or [{}])[0]
    check(rec.get("steps") == ["f8"] and st_of(K, "f8").get("movedTo") == f"sub1-{K}" and S.items[K]["status"] == "building" and status(K)["a8"] == "running"
          and rec["why"] == "stopped by hand by Brett" and len(told(f"sub1-{K}")) == 1 and "f8.py" in files_at(rec["branch"]) and not own(K, "f8"),
          "a step that failed without its run being read (stopped by hand) leaves for a sub build too; the build is not failed", [rec.get("steps"), S.items[K]["status"], p])
    if have_tmux:
        left_ses = (hang._tmux("list-sessions", "-F", "#S") or "").split()
        check(f"axf-{name_of(K, 'f8')}" not in left_ses and not Path(f"/proc/{pid}").exists() and "axf-pv1-p-other-x9" in left_ses,
              "the runs of the step that leaves are stopped with everything they started; a run of another build is left alone", left_ses)
    go(K, "f8"); go(K, "a8")  # noqa: E702

    # ── 7. the sub build: after Brett's word, from main, with the later tries; never a sub build of its own ─────────
    # p-two's sub build (three steps): the failed step is fixed on its second try, the rest runs, it goes to its PR
    S.word(sub2)
    S.items[B]["status"] = "built"   # the build it came from is still in the pipeline (its PR is not merged yet)
    will(sub2, "f2", "echo whole > f2.py; git add -A; git commit -qm done", stage="t2")
    n0 = len(launches())
    p = a_pass(sub2)
    check(len(launches()) == n0 and status(sub2) == {"f2": "todo", "c2": "todo", "e2": "todo"} and not bwt(sub2).exists(),
          "a sub build does not start while the build it came from is still in the pipeline", [launches()[n0:], p])
    S.items[B]["status"] = "landed"
    will(sub2, "c2", "echo c > c2.py")
    will(sub2, "e2", "echo e > e2.py")
    a_pass(sub2)
    t2 = name_of(sub2, "f2", "t2")
    brief = (HD / f"{t2}.brief").read_text() if started(t2) else ""
    check(launches()[n0:][:1] == [t2] and "try 2 of 3" in st_of(sub2, "f2")["result"] and name_of(sub2, "f2") not in launches(),
          "once that build has landed, its failed step starts on try 2 (on Fable), not on a first try", [launches()[n0:], st_of(sub2, "f2").get("result")])
    check(brief.startswith("Try 2. Why the last try (try 1) failed") and "exit 1" in brief and "This build is a sub build" in brief and S.items[sub2]["origin"]["branch"] in brief
          and "Do step f2." in brief,
          "its brief starts with why the first try failed, says it is a sub build and where the unfinished work is", brief[:700])
    check((bwt(sub2) / "base.py").exists() and sh("merge-base", "--is-ancestor", "origin/main", "HEAD", cwd=bwt(sub2)) == ""
          and sh("show", f"claude/pv1-{sub2}:f2.py", cwd=SCR) == "half",
          "it starts from main, with the unfinished work from the kept branch merged in", sorted(x.name for x in bwt(sub2).iterdir()))
    check(ended(sub2, "f2", "t2") and passes(sub2, lambda: S.items[sub2]["status"] == "testing", 8),
          "the fixed step is done on its second try, the steps that need it run, and the sub build goes to its PR by itself", [status(sub2), S.items[sub2]["status"], S.items[sub2].get("note")])
    sh("fetch", "-q", "origin", cwd=SCR)
    check({"f2.py", "c2.py", "e2.py"} <= files_at(f"origin/claude/pv1-{sub2}") and sh("show", f"origin/claude/pv1-{sub2}:f2.py", cwd=SCR) == "whole"
          and [st.get("result", "")[:10] for st in S.items[sub2]["steps"]][0].startswith("try 2 of 3"),
          "its PR holds the finished work of all three steps", sorted(files_at(f"origin/claude/pv1-{sub2}")))
    # p-one's sub build (the failed step alone): every later try fails there
    S.word(sub1)
    S.items[A]["status"] = "landed"
    for stg in jam.STAGES[1:]:
        will(sub1, "f1", "echo half again > f1.py", code=1, stage=stg)
    n0 = len(launches())
    a_pass(sub1)
    ended(sub1, "f1", "t2")
    p = a_pass(sub1)
    t3 = name_of(sub1, "f1", "t3")
    brief3 = (HD / f"{t3}.brief").read_text() if started(t3) else ""
    check(launches()[n0:] == [name_of(sub1, "f1", "t2"), t3] and not any(r.get("moved") for r in S.reports if r["id"] == sub1)
          and not any(k.startswith("sub") and k.endswith(sub1) and k != sub1 for k in S.items) and not told(f"sub1-{sub1}") and not p["stuck"],
          "a step that fails in a sub build gets its next try there: no sub build of a sub build", [launches()[n0:], [k for k in S.items if sub1 in k]])
    check(brief3.count("exit 1") >= 2 and "Try 1" in brief3 and "Try 2" in brief3, "the third try's brief holds every failure so far (the first from the build it came from)", brief3[:900])
    for stg in jam.STAGES[2:]:
        ended(sub1, "f1", stg)
        p = a_pass(sub1)
    kept = st_of(sub1, "f1").get("tries") or []
    check(S.items[sub1]["status"] == "failed" and [e["kind"] for e in EVENTS if e["id"] == sub1] == ["failed"] and len(kept) == len(jam.STAGES)
          and all(list(x) == TRY_KEYS for x in kept) and f"failed after {len(jam.STAGES)} tries in all" in (S.items[sub1].get("note") or "")
          and all(name_of(sub1, "f1", stg) in launches() for stg in jam.STAGES[1:]),
          "after the last try the sub build fails and says why, with every try (the first in the build it came from)", [S.items[sub1]["status"], S.items[sub1].get("note"), len(kept)])
finally:
    subbuild.HOOK = None
    for f in list(HD.glob("hold-*")):   # let every stand-in run that is still held end
        (HD / f"go-{f.name[5:]}").write_text("")
    time.sleep(0.3)
    end_standins()
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_subbuild_move.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
