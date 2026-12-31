"""The launcher's queue part: builds are split while they wait and start the moment a slot is theirs (build p-a22af5e9).

    python3 apps/devconsole/plugins/pipeline/host/test_launcher.py      (exit 1 on a failure)

The splitter and the driver are stand-ins (no model, no console, no Build Studio); main is a small git repository in a
temp folder and the pipeline's data folder is a temp folder too. Fails when:
- a build waiting in the queue is not split before its turn, or does not start at once when a slot is free
- a build is split again although main changed no file it uses, or not split again (with the files in the log) when it did
- with six slots and two builds the second is not handed on while the first runs
- the front build does not get its slot back first, or two builds that share a file start side by side on it
- more builds run at once than Brett's own number
- a restart in the middle splits or starts anything twice
- a slot stays free for more than a minute (stand-in clock) while work is ready
"""
from __future__ import annotations

import importlib
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
TMP = tempfile.mkdtemp(prefix="axf-test-launcher-")
os.environ["AXF_PIPELINE_V1_DIR"] = str(Path(TMP) / "pv1")
sys.path.insert(0, str(HERE.parent))

from host import launcher, queue_split, sched  # noqa: E402

fails: list[str] = []
passed = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed
    if ok:
        passed += 1
        print(f"  ok  {what}")
    else:
        fails.append(what)
        print(f"FAIL  {what}  got: {got!r}"[:600])


ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
       "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=ENV).stdout.strip()


def commit(repo: Path, files: dict[str, str], msg: str) -> str:
    for rel, text in files.items():
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", msg)
    return git(repo, "rev-parse", "HEAD")


class Splitter:
    """Stand-in for splitter.design: the build's own steps, each with its files; counts the calls per build."""

    def __init__(self, slow: float = 0.0):
        self.calls: dict[str, int] = {}
        self.slow = slow
        self.lock = threading.Lock()

    def __call__(self, item, repo, slots):
        with self.lock:
            self.calls[item["id"]] = self.calls.get(item["id"], 0) + 1
        if self.slow:
            time.sleep(self.slow)
        return {"by": "fable", "steps": [{"id": s["id"], "files": list(s.get("files") or []), "after": list(s.get("after") or []),
                                          "minutes": s.get("minutes", 10)} for s in item["steps"]]}


class Driver:
    """Stand-in for the driver's take: records what it was handed."""

    def __init__(self):
        self.got: list[str] = []

    def __call__(self, entry, split):
        self.got.append(entry["id"])
        return {"ok": True}


def build(bid: str, *files: str, minutes: int = 10) -> dict:
    return {"id": bid, "state": "queued", "steps": [{"id": f"s{i}", "files": [f], "minutes": minutes} for i, f in enumerate(files, 1)]}


def running(bid: str, *steps: tuple[str, str]) -> dict:
    """A build in the pipeline as the driver sees it: (file, state) per step."""
    return {"id": bid, "steps": [{"id": f"s{i}", "files": [f], "state": st} for i, (f, st) in enumerate(steps, 1)]}


def reset() -> None:
    for f in launcher.splits_dir().glob("*"):
        f.unlink()
    for f in launcher.splits_dir().glob(".*"):
        f.unlink()


def main() -> int:
    repo = Path(TMP) / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    sha0 = commit(repo, {"a.py": "a\n", "b.py": "b\n", "c.py": "c\n", "z.txt": "z\n"}, "start")
    check(launcher.main_sha(repo) == sha0, "main's commit is read (origin/main, else main)", launcher.main_sha(repo))

    # --- a build waiting in the queue is split before its turn and starts at once when a slot is free -----------
    sp, dr = Splitter(), Driver()
    q = [build("B1", "a.py", "a2.py"), build("B2", "b.py", "b2.py")]
    got = launcher.split_waiting(q, repo, sha0, sp)
    check([g["state"] for g in got] == ["split", "split"], "both queued builds are split while they wait", got)
    check(queue_split.kept("B2") is not None and queue_split.to_split_now(q) == [], "the splits are kept with main's commit")
    check(launcher.split_waiting(q, repo, sha0, sp) == [] and sp.calls == {"B1": 1, "B2": 1}, "a kept split is not split again", sp.calls)
    r = launcher.take(q, [], dr, repo, sha0, sp, slots=6)
    check(dr.got == ["B1", "B2"], "six slots with two builds: both start at once (the second does not wait for the first)", r)
    check(sp.calls == {"B1": 1, "B2": 1} and all(h["how"] == "use" for h in r["handed"]), "on their turn the kept splits are used, nothing split again", (sp.calls, r))
    check(r["slotLine"] is None, "nothing queued is left waiting with a slot free", r["slotLine"])

    # --- six slots, two builds: the second is handed on while the first runs -----------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B2", "b.py", "b2.py")]
    launcher.split_waiting(q, repo, sha0, sp)
    r = launcher.take(q, [running("B1", ("a.py", "running"), ("a2.py", "running"), ("a3.py", "done"))], dr, repo, sha0, sp, slots=6)
    check(dr.got == ["B2"] and r["handed"][0]["steps"] == ["s1", "s2"], "the second build is handed on while the first runs", r)

    # --- the front build gets its slot back first ----------------------------------------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B2", "b.py")]
    launcher.split_waiting(q, repo, sha0, sp)
    front = running("B1", ("a.py", "running"), ("a2.py", "waiting"))
    r = launcher.take(q, [front], dr, repo, sha0, sp, slots=2)
    check(dr.got == [], "the front build's ready step takes the free slot first", r)
    r = launcher.take(q, [front], dr, repo, sha0, sp, slots=3)
    check(dr.got == ["B2"], "with a slot left over the next build takes it", r)

    # --- two builds that share a file do not start side by side on it ---------------------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B2", "a.py")]
    launcher.split_waiting(q, repo, sha0, sp)
    r = launcher.take(q, [running("B1", ("a.py", "running"))], dr, repo, sha0, sp, slots=6)
    check(dr.got == [] and "a.py" in (r["slotLine"] or ""), "a build sharing a running build's file waits, and the slot line says why", r)

    # --- Brett's own number is the most ----------------------------------------------------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B2", "b.py"), build("B3", "c.py")]
    launcher.split_waiting(q, repo, sha0, sp)
    r = launcher.take(q, [running("B1", ("a.py", "running"))], dr, repo, sha0, sp, slots=6, max_builds=2)
    check(dr.got == ["B2"], "never more builds at once than Brett's own number", r)
    check("limit" in (r["slotLine"] or ""), "the slot line says his limit is reached", r["slotLine"])
    dr2 = Driver()
    launcher.take(q, [running("B1", ("a.py", "running"))], dr2, repo, sha0, sp, slots=6)
    check(dr2.got == ["B3"], "without his number: as many builds as fill the slots (B2 was handed on already)", dr2.got)

    # --- split again only when main changed files it uses ----------------------------------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B1", "a.py"), build("B2", "b.py")]
    launcher.split_waiting(q, repo, sha0, sp)
    sha1 = commit(repo, {"z.txt": "z2\n"}, "a file nobody uses")
    t = launcher.turn(q[0], repo, sha1, sp)
    check(t["how"] == "use" and sp.calls["B1"] == 1, "main changed no file it uses: the kept split is used", (t, sp.calls))
    sha2 = commit(repo, {"b.py": "b2\n"}, "a file B2 uses")
    r = launcher.take(q, [], dr, repo, sha2, sp, slots=6)
    how = {h["id"]: h for h in r["handed"]}
    check(how["B1"]["how"] == "use" and sp.calls["B1"] == 1, "B1's files are untouched: its kept split is used", r)
    check(how["B2"]["how"] == "split_again" and how["B2"]["changed"] == ["b.py"] and sp.calls["B2"] == 2,
          "main changed b.py: B2 is split again, once", (r, sp.calls))
    check(any("b.py" in x and "split again" in x for x in r["log"]), "the changed files are in the log", r["log"])
    check(queue_split.still_good("B2", repo, sha2)["good"], "the new split is kept on main's new commit")

    # --- the front build of an empty line is split on its turn when nothing was kept ------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B1", "a.py"), build("B2", "b.py")]
    r = launcher.take(q, [], dr, repo, sha2, sp, slots=6)
    check(dr.got == ["B1"] and r["handed"][0]["how"] == "split" and r["waiting"] == ["B2"],
          "with nothing kept the front build is split on its turn; the next waits for its split", r)

    # --- a restart in the middle splits nothing twice and starts nothing twice -----------------------------------
    reset()
    sp, dr = Splitter(), Driver()
    q = [build("B1", "a.py"), build("B2", "b.py"), build("B3", "c.py")]
    calls = {"n": 0}

    def crash_on_b2(item, repo_, slots):
        calls["n"] += 1
        if item["id"] == "B2":
            raise RuntimeError("the host went down half way")
        return sp(item, repo_, slots)

    got = launcher.split_waiting(q, repo, sha2, crash_on_b2)
    check([g["state"] for g in got] == ["split", "failed", "split"], "a split cut off half way keeps nothing for that build", got)
    r = launcher.take(q[:1], [], dr, repo, sha2, sp, slots=6)
    check(dr.got == ["B1"], "B1 is handed on before the restart", r)
    importlib.reload(queue_split)
    importlib.reload(sched)
    importlib.reload(launcher)   # the restart: everything is read again from disk
    launcher.split_waiting(q, repo, sha2, sp)
    check(sp.calls == {"B1": 1, "B2": 1, "B3": 1}, "after the restart only the build left without a split is split, once", sp.calls)
    dr2 = Driver()
    r = launcher.take(q, [], dr2, repo, sha2, sp, slots=6)
    check(dr2.got == ["B2", "B3"], "B1 (handed on before the restart, not yet listed as running) is not started twice", r)
    dr3 = Driver()
    launcher.take(q, [], dr3, repo, sha2, sp, slots=6)
    check(dr3.got == [], "a second pass after the restart starts nothing", dr3.got)
    check(launcher.forget("B1") and not launcher.started_mark("B1") and queue_split.kept("B1") is None,
          "forget drops a build's kept split and its mark")

    # --- a background split and a turn of the same build at once: split once ------------------------------------
    reset()
    sp = Splitter(slow=0.5)
    q = [build("B1", "a.py")]
    check(launcher.split_in_background(q, repo, sha2, sp), "the split runs in the background")
    time.sleep(0.1)
    t = launcher.turn(q[0], repo, sha2, sp)
    launcher._BG["thread"].join(5)
    check(sp.calls == {"B1": 1} and t["how"] == "use", "its turn waits for the split running in the background; split once", (sp.calls, t["how"]))
    check(not launcher.split_in_background(q, repo, sha2, sp), "nothing left to split: no thread started")

    # --- a slot free for more than a minute with work ready is a failure (stand-in clock) -------------------------
    reset()
    sp = Splitter()
    files = [f"f{i}.py" for i in range(20)]
    queue = [build(f"Q{n}", *files[n * 4:(n + 1) * 4], minutes=3 + n) for n in range(5)]
    launcher.split_waiting(queue, repo, sha2, sp)
    line: list[dict] = []       # the builds in the pipeline, sched shape
    ends: dict[tuple[str, str], int] = {}

    def hand(entry, split):
        line.append(launcher.sched_build(entry["id"], split, entry))
        return {"ok": True}

    idle_for, worst, minute = 0, 0, 0
    for minute in range(120):
        for b in line:   # steps that end now
            for s in b["steps"]:
                if s["state"] == "running" and ends.get((b["id"], s["id"])) == minute:
                    s["state"] = "done"
        left = [e for e in queue if e["id"] not in {b["id"] for b in line}]
        launcher.take(left, line, hand, repo, sha2, sp, slots=6)
        for bid, sid in sched.pick(line, slots=6):   # the driver stand-in starts every step the scheduler picks
            b = next(x for x in line if x["id"] == bid)
            s = next(x for x in b["steps"] if x["id"] == sid)
            s["state"] = "running"
            ends[(bid, sid)] = minute + int(next(x for x in queue if x["id"] == bid)["steps"][0]["minutes"])
        busy = sum(1 for b in line for s in b["steps"] if s["state"] == "running")
        ready_work = any(sched.ready(b) for b in line) or bool([e for e in queue if e["id"] not in {b["id"] for b in line}])
        idle_for = idle_for + 1 if busy < 6 and ready_work else 0
        worst = max(worst, idle_for)
        if all(s["state"] == "done" for b in line for s in b["steps"]) and len(line) == len(queue):
            break
    check(worst <= 1, "no slot is free for more than a minute while work is ready", worst)
    check(len(line) == 5 and all(s["state"] == "done" for b in line for s in b["steps"]), "every build ran to the end", minute)

    print(f"\n{passed} passed, {len(fails)} failed")
    return 1 if fails else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    finally:
        import shutil
        shutil.rmtree(TMP, ignore_errors=True)
