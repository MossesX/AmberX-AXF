"""The hang check (host/hang.py): a dead run is stopped in time, a working one never is.

    python3 apps/devconsole/plugins/pipeline/host/test_hang.py      (exit 1 on a failure)

Real processes, shortened times (a hang time of two seconds instead of five minutes, a look every 0.3 s). The run is
a stand-in shell in a session of its own, the way the launcher's tmux pane is; nothing of the pipeline is started and
no console is asked. Fails when:
- hangMinutes is not 5 by default, 2 is not allowed, a value below 2 is, or a value Brett set does not stay
- a silent run whose test is busy is stopped (the Dec 31 2026 case), or one that writes its log or a file is
- a run that only thinks (nothing written, but an answer coming in over the network) is stopped
- a dead run is kept because the launcher's own helper beside it (watch live) is busy
- a run with nothing at all is not stopped within the hang time and two looks, or is stopped before the hang time
- a paused, throttled or account-waiting run is stopped, or is stopped the moment the hold ends (19 minutes, Dec 31)
- a process the stopped run started is left behind (a background test, a child handed to init, one in a session of
  its own that was seen before), or a process that is not the run's is stopped
- a run that ended its turn with its own tests still going is called dead, or is not given its 20 minutes
- the step's line does not say how long it was silent, what it was doing last, and that it was stopped
- the check cannot run on a timer of its own, or what it saw is not read back by the next pass (tmux, when there is one)

The wiring (`wiring`): the pipeline's own paths (host collect, its timer watch_hangs, driver.drive, drive.apply_settings,
the jam fix's briefs) with the same real processes and shortened times. Stood in for: Build Studio (a small object),
the launch plan, git's start ref and the next try's launch (recorded, not started), and the run's tmux session (its
first process is named to the hang check directly). Fails when:
- collect stops a silent run whose test is busy, or does not stop a run with nothing at all within the hang time and
  two looks, or leaves one of its processes behind, or does not send the step up the ladder (try 2) as a hung run
- a paused, throttled or account-waiting run is stopped, or is stopped the moment the hold ends
- a dead run is not stopped while the pass is busy with something slow (the pass's own timer), a working one is, or
  the next pass does not read the stop the timer made
- a run that ended its turn well with its own tests still going is counted as a failed try or collected before they
  end, or they are not stopped at their own limit
- hangMinutes is not 5 by default where the host reads it, 2 is not allowed, or a value Brett set does not stay
- the step's line (its result, the next try's reason, the log's last line) does not hold how long it was silent, what
  it was doing last and that it was stopped; or a brief lacks the two lines on tests
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import host as PV  # noqa: E402
from host import driver, hang, jam, launcher, throttle  # noqa: E402

fails = passed = 0
H = 2.0        # the hang time here
GAP = 0.3      # between two looks
BUSY_PY = "import time\nwhile True:\n    pass\n"
hang.TMUX = ["tmux", "-L", f"axf-hang-test-{os.getpid()}"]   # never the tmux the real runs live in
TMP = Path(tempfile.mkdtemp(prefix="axf-hang-test-"))
started: list[subprocess.Popen] = []


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def worktree(name: str) -> Path:
    wt = TMP / name
    (wt / "src").mkdir(parents=True)
    (wt / "src" / "a.py").write_text("A = 1\n")
    (wt / "busy.py").write_text(BUSY_PY)
    old = time.time() - 3600
    for f in (wt / "src" / "a.py", wt / "busy.py", wt / "src", wt):
        os.utime(f, (old, old))
    return wt


def spawn(wt: Path, script: str) -> subprocess.Popen:
    """A run's first process: a shell in a session of its own, in the worktree."""
    p = subprocess.Popen(["bash", "-c", script], cwd=wt, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    started.append(p)
    time.sleep(0.4)
    return p


def alive(pid: int) -> bool:
    for p in started:
        p.poll()   # a child of this test that ended is taken off the table
    t = hang.procs()
    return pid in t and t[pid].state != "Z"


def gone(pids, within: float = 3.0) -> bool:
    end = time.time() + within
    while time.time() < end:
        if not any(alive(p) for p in pids):
            return True
        time.sleep(0.05)
    return False


def looks(run: hang.Run, seconds: float, until: tuple = (), **kw) -> list[tuple[float, dict]]:
    """Look every GAP for `seconds` (or until one of these verdicts): [(seconds since the first look, answer)]."""
    out, t0 = [], time.time()
    while time.time() - t0 < seconds:
        r = hang.check(run, hang=H, **kw)
        out.append((time.time() - t0, r))
        if r["verdict"] in until:
            break
        time.sleep(GAP)
    return out


def main() -> None:
    # ── the setting ─────────────────────────────────────────────────────────────────────────────────────────────────
    check(hang.hang_minutes({}) == 5 and hang.hang_minutes(None) == 5 and hang.hang_s({}) == 300, "hangMinutes: 5 when nothing is set", hang.hang_minutes({}))
    check(hang.hang_minutes({"hangMinutes": 2}) == 2 and hang.hang_s({"hangMinutes": 2}) == 120, "hangMinutes: 2 is allowed")
    check([hang.hang_minutes({"hangMinutes": v}) for v in (1, 0, -5, 1.9)] == [2, 2, 2, 2], "hangMinutes: below 2 is not (it is 2)",
          [hang.hang_minutes({"hangMinutes": v}) for v in (1, 0, -5, 1.9)])
    check([hang.hang_minutes({"hangMinutes": v}) for v in (15, 30, 3, "45", 240, 999)] == [15, 30, 3, 45, 240, 240], "hangMinutes: a value Brett set stays (15, 30, 3), up to 240",
          [hang.hang_minutes({"hangMinutes": v}) for v in (15, 30, 3, "45", 240, 999)])
    check([hang.hang_minutes({"hangMinutes": v}) for v in ("soon", None, True, [])] == [5, 5, 5, 5], "hangMinutes: something that is no number is the default")
    check(hang.MIN_MIN == 2 and hang.DEFAULT_MIN == 5 and hang.TESTS_MAX_S == 20 * 60 and hang.CHECK_S <= 120 and hang.EXIT == jam.HUNG_EXIT,
          "the numbers: 5 by default, 2 at the least, 20 minutes for tests left going, a look at least every two minutes, jam's exit")
    check(hang.DEFAULT_MIN * 60 + 2 * hang.CHECK_S <= 7 * 60, "five minutes of nothing and a look every CHECK_S is a stop within seven minutes")
    check(sorted(hang.OWN) == sorted(x.lstrip("/") for x in launcher.OWN_FILES), "the launcher's own files are the ones left out of the worktree walk", hang.OWN)
    b = hang.BRIEF_LINES.lower()
    check("foreground" in b and "time limit" in b and "still running" in b and len(hang.BRIEF_LINES.splitlines()) == 2, "the two brief lines: tests in the foreground with a time limit, never end on still running", hang.BRIEF_LINES)

    # ── a silent run with a busy test is kept (Dec 31 2026) ─────────────────────────────────────────────────────────
    wt = worktree("busy")
    root = spawn(wt, "python3 busy.py & sleep 300")
    run = hang.Run("pv1-t-busy", wt, time.time(), (root.pid,))
    kids = [p for p in hang.tree([root.pid]) if p != root.pid]
    seen = looks(run, 3 * H)
    check(len(kids) == 2 and all(r["verdict"] == "keep" for _, r in seen) and all(alive(p) for p in [root.pid, *kids]),
          "a run that writes nothing while its test is busy is kept, three hang times long", [(round(t, 1), r["verdict"], r["why"]) for t, r in seen][-3:])
    check(seen[-1][1]["silentS"] < H and "processor" in seen[-1][1]["why"], "what kept it is said: processor time was used", seen[-1][1]["why"])
    bystander = spawn(wt, "sleep 300")   # in the same worktree, but not the run's
    s = hang.stop(run)
    check(gone([root.pid, *kids]) and s["stopped"] == 3 and not s["left"], "stopping it stops the busy test with it", s)
    check(alive(bystander.pid) and alive(os.getpid()), "a process that is not the run's is left alone, and so is this one")

    # ── a run with nothing at all is stopped in time, with everything it started ────────────────────────────────────
    wt = worktree("dead")
    raw = wt / "pv1-t-dead.jsonl"
    raw.write_text(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Running the checks."}, {"type": "tool_use", "name": "Bash",
                   "input": {"command": "node framework/cli/ci-scope.mjs tests --run"}}]}}) + "\n" + json.dumps({"type": "user", "message": {"content": []}}) + "\n")
    (wt / "pv1-t-dead.log").write_text("● Bash node framework/cli/ci-scope.mjs tests --run\n")
    # a background test, a child handed to init, and one in a session of its own
    # ... and the launcher's own helper, which is busy for as long as the session lives and says nothing about the run
    (wt / "watch-live.mjs").write_text(BUSY_PY)
    os.utime(wt / "watch-live.mjs", (time.time() - 3600,) * 2)
    root = spawn(wt, "sleep 300 & (sleep 301 &) ; setsid bash -c 'sleep 302' & python3 watch-live.mjs & sleep 303")
    run = hang.Run("pv1-t-dead", wt, time.time(), (root.pid,))
    t0 = time.time()
    seen = looks(run, H + 4, until=("stop",))
    took, last = seen[-1]
    kids = [int(p) for p in hang._load(run)["pids"] if int(p) != root.pid]
    check(last["verdict"] == "stop" and H <= took <= H + 2 * GAP + 0.6, "a run with no output, no file and no processor time is stopped after the hang time, within two looks",
          [(round(t, 1), r["verdict"]) for t, r in seen])
    check(all(r["verdict"] == "keep" for _, r in seen[:-1]), "and never before the hang time")
    check(len(kids) >= 5 and last["procs"] == len(kids) + 1 and sum(v[3] for v in hang._load(run)["pids"].values()) == 1,
          "its process tree holds the background test, the child handed to init, the one in its own session and the launcher's busy helper, which kept nothing alive", [kids, last["procs"]])
    os.kill(root.pid, 9)   # the launcher's shell dies first: its children now hang under init
    check(gone([root.pid]), "(the run's first process is gone)")
    s = hang.stop(run)
    check(gone(kids) and s["stopped"] == len(kids) and not s["left"], "the processes it left behind are gone, also once nothing holds them together", [s, [p for p in kids if alive(p)]])
    check(alive(bystander.pid), "and still nothing else was stopped")
    ln = hang.line(last, s)
    check("silent for 2 s" in ln and "no output, no file written" in ln and "no processor time" in ln and "It was stopped" in ln and "node framework/cli/ci-scope.mjs tests --run" in ln and f"stopped {len(kids)} processes" in ln,
          "the step's line says how long it was silent, what it was doing last, and that it was stopped", ln)
    check(last.get("line") and "silent for" in last["line"], "the check's own answer carries the line too", last.get("line"))
    check(hang._load(run) is None, "a stopped run is forgotten")
    check(time.time() - t0 < H + 12, "(the stop itself took seconds)")

    # ── output or a file written keeps a run ────────────────────────────────────────────────────────────────────────
    wt = worktree("log")
    root = spawn(wt, "while true; do echo line >> pv1-t-log.log; sleep 0.3; done")
    run = hang.Run("pv1-t-log", wt, time.time(), (root.pid,))
    seen = looks(run, 2.5 * H)
    check(all(r["verdict"] == "keep" for _, r in seen) and "log" in seen[-1][1]["why"], "a run that writes its log is kept", seen[-1][1]["why"])
    hang.stop(run)
    wt = worktree("file")
    root = spawn(wt, "mkdir -p out/deep; while true; do date > out/deep/built.txt; sleep 0.3; done")
    run = hang.Run("pv1-t-file", wt, time.time(), (root.pid,))
    seen = looks(run, 2.5 * H)
    check(all(r["verdict"] == "keep" for _, r in seen) and "out/deep/built.txt" in seen[-1][1]["why"], "a run that writes a file in its worktree is kept, and the file is named", seen[-1][1]["why"])
    hang.stop(run)
    wt = worktree("walk")
    (wt / "pv1-other-run.log").write_text("another run's log\n")
    (wt / ".axf-watch-live.log").write_text("x\n")
    outside = TMP / "outside.txt"
    outside.write_text("new\n")
    (wt / "link").symlink_to(TMP)
    (wt / "node_modules" / "pkg" / "lib").mkdir(parents=True)
    (wt / "node_modules" / "pkg" / "lib" / "index.js").write_text("x\n")
    old = time.time() - 1800
    for f in (wt / "node_modules" / "pkg" / "lib", wt / "node_modules" / "pkg", wt / "node_modules", wt / "link"):
        os.utime(f, (old, old), follow_symlinks=False)
    n = hang.newest(hang.Run("pv1-t-walk", wt))
    check(n["whole"] and n["at"] < time.time() - 1700 and n["path"] in ("node_modules", "node_modules/pkg", "node_modules/pkg/lib", "link"),
          "the walk leaves out the launcher's own files, what a link points at and the files inside node_modules", n)
    (wt / "node_modules" / "newpkg").mkdir()
    check(hang.newest(hang.Run("pv1-t-walk", wt))["path"] in ("node_modules/newpkg", "node_modules"), "a package added to node_modules still shows")
    subprocess.run(["git", "init", "-q", "."], cwd=wt, capture_output=True)
    check(hang.newest(hang.Run("pv1-t-walk", wt))["path"].startswith(".git/") or not shutil.which("git"), "the worktree's own git files count (a commit shows)")

    # ── a run that thinks: nothing written, next to no processor time, but an answer is coming in ───────────────────
    if shutil.which("ss"):
        wt = worktree("thinks")
        (wt / "stream.py").write_text("import socket, sys, time\nsrv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen(1)\n"
                                      "import os\nif os.fork() == 0:\n    c = socket.create_connection(srv.getsockname())\n    while True:\n        c.recv(65536)\n"
                                      "s, _ = srv.accept()\nwhile True:\n    s.sendall(b'x' * 4096); time.sleep(0.1)\n")
        os.utime(wt / "stream.py", (time.time() - 3600,) * 2)
        root = spawn(wt, "python3 stream.py")
        run = hang.Run("pv1-t-thinks", wt, time.time(), (root.pid,))
        seen = looks(run, 2.5 * H)
        check(all(r["verdict"] == "keep" for _, r in seen) and "answer was coming in" in seen[-1][1]["why"], "a run that only receives an answer (it thinks) is kept", [(round(t, 1), r["verdict"], r["why"]) for t, r in seen][-2:])
        hang.stop(run)
        check(gone([root.pid]), "(the thinking run is gone)")
    else:
        print("  (no ss here: the network part was not run)")

    # ── a paused, throttled or waiting run is not stopped, and not the moment the hold ends ─────────────────────────
    for held in ("paused", "throttled", "account"):
        wt = worktree(f"held-{held}")
        root = spawn(wt, "sleep 300")
        run = hang.Run(f"pv1-t-{held}", wt, time.time(), (root.pid,))
        seen = looks(run, 2 * H, held=held)
        check(all(r["verdict"] == "keep" for _, r in seen) and alive(root.pid) and hang.HELD[held] in seen[-1][1]["why"],
              f"a dead-silent run is not stopped while {hang.HELD[held]}", seen[-1][1])
        t_free = time.time()
        after = looks(run, H + 4, until=("stop",))
        took = time.time() - t_free
        check(after[0][1]["verdict"] == "keep" and after[-1][1]["verdict"] == "stop" and H - GAP <= took <= H + 3 * GAP + 0.6,
              f"once that is over ({held}) the held time is not counted: it is stopped a full hang time later, not at once",
              [round(took, 1), [(round(t, 1), r["verdict"], r["silentS"]) for t, r in after]])
        hang.stop(run)
        check(gone([root.pid]), f"and then it is gone ({held})")

    # ── a run that ended its turn while its own tests go on is not a dead run ───────────────────────────────────────
    wt = worktree("tests")
    root = spawn(wt, "(python3 busy.py &) ; sleep 1.2")
    run = hang.Run("pv1-t-tests", wt, time.time(), (root.pid,))
    first = hang.check(run, hang=H)
    test_pid = next(int(p) for p in hang._load(run)["pids"] if int(p) != root.pid)
    check(first["verdict"] == "keep" and first["loose"] == 1, "(the run is going, its test in the background was seen)", first)
    check(gone([root.pid]), "(the run ended its turn)")
    ended = time.time()
    seen = looks(run, 2 * H, ended_at=ended)
    check(all(r["verdict"] == "tests" for _, r in seen) and alive(test_pid), "a run that ended while its own test is still busy is told apart: `tests`, never stop, two hang times long",
          [(round(t, 1), r["verdict"], r["why"]) for t, r in seen][-2:])
    st = hang._load(run)
    v19 = hang.verdict(st, ended + 19 * 60 + 59, hang=300, ended_at=ended)
    v20 = hang.verdict({**st, "last": ended + 20 * 60}, ended + 20 * 60 + 1, hang=300, ended_at=ended)
    check(v19["verdict"] in ("tests", "over") and "20 min" not in v19["why"].split("limit")[0] and v20["verdict"] == "over" and "limit is 20 min" in v20["why"],
          "it gets its own limit of 20 minutes: over once they have passed", [v19, v20])
    busy19 = hang.verdict({**st, "last": ended + 19 * 60}, ended + 19 * 60 + 59, hang=300, ended_at=ended)
    check(busy19["verdict"] == "tests", "a test still working 19 minutes after the run ended is not called dead", busy19)
    short = looks(run, 6, until=("over",), ended_at=ended, tests_max=2 * H + 1)
    check(short[-1][1]["verdict"] == "over" and "line" in short[-1][1] and "ended its turn" in short[-1][1]["line"], "past its limit the answer is `over`, with a line that says the run had ended its turn", short[-1][1])
    keeper = spawn(wt, "sleep 300")   # stands in for the launcher's shell, which stays a while after the run ended
    run2 = hang.Run("pv1-t-tests", wt, run.launched, (keeper.pid,))
    hang.check(run2, hang=H, ended_at=ended)
    s = hang.stop(run2, only_loose=True)
    check(gone([test_pid]) and alive(keeper.pid) and s["stopped"] == 1, "stopping what an ended run left behind stops its test and leaves the launcher's own shell", s)
    after = hang.check(run2, hang=H, ended_at=ended)
    check(after["verdict"] == "ended", "with nothing left going the answer is `ended`", after)
    hang.stop(run2)
    wt = worktree("idle-left")
    root = spawn(wt, "(sleep 300 &) ; sleep 0.8")
    run = hang.Run("pv1-t-idle-left", wt, time.time(), (root.pid,))
    t_first = time.time()
    hang.check(run, hang=H)
    check(gone([root.pid]), "(another run ended its turn)")
    seen = looks(run, H + 4, until=("over",), ended_at=time.time())
    check(seen[0][1]["verdict"] == "tests" and seen[-1][1]["verdict"] == "over" and "did nothing" in seen[-1][1]["why"] and time.time() - t_first >= H,
          "what an ended run left behind that does nothing is over after the hang time", [(round(t, 1), r["verdict"]) for t, r in seen])
    hang.stop(run)

    # ── a timer of its own ──────────────────────────────────────────────────────────────────────────────────────────
    wt = worktree("timer")
    root = spawn(wt, "sleep 300")
    run = hang.Run("pv1-t-timer", wt, time.time(), (root.pid,))
    got: list[str] = []
    errors: list[BaseException] = []

    def look() -> None:
        if len(got) == 1:
            got.append("raised")
            raise RuntimeError("one look fails")
        got.append(hang.check(run, hang=H)["verdict"])

    end = hang.every(look, 0.2)
    t0 = time.time()
    subprocess.run(["sleep", str(H + 1.2)])   # the pass is busy with something slow
    end()
    n = len(got)
    time.sleep(0.5)
    check("stop" in got and got[1] == "raised" and got.index("stop") * 0.2 <= H + 1.2, "the check runs on a timer of its own while the pass is busy, and a look that fails does not end it", got)
    check(len(got) == n and time.time() - t0 < H + 4, "and it ends when the pass says so")

    def many() -> None:
        try:
            for _ in range(15):
                hang.check(run, hang=3600)
        except BaseException as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=many) for _ in range(4)]
    [t.start() for t in threads]
    [t.join(60) for t in threads]
    check(not errors and hang.check(run, hang=3600)["verdict"] == "keep", "four threads looking at one run at once: no error, one answer", errors[:1])
    again = hang.Run(run.name, wt, time.time() + 1)   # the same name, launched anew: the old looks are not its own
    check(hang._load(run) is not None and hang._load(again) is None, "a run of the same name that was sent again starts with no silence counted")
    hang.stop(run)
    check(gone([root.pid]), "(the timer's run is gone)")

    # ── what one pass saw is read by the next (a tmux server of its own) ────────────────────────────────────────────
    if shutil.which("tmux"):
        wt = worktree("tmux")
        name = "pv1-t-tmux"
        try:
            made = subprocess.run([*hang.TMUX, "new-session", "-d", "-s", f"axf-{name}", "-c", str(wt), "sleep 300 & sleep 300"], capture_output=True, text=True, timeout=20)
            subprocess.run([*hang.TMUX, "new-session", "-d", "-s", f"axf-{name}-other", "sleep 300"], capture_output=True, timeout=20)
            run = hang.Run(name, wt, time.time())
            first = hang.check(run, hang=H)
            check(made.returncode == 0 and hang.sessions(name) == [f"axf-{name}"] and first["procs"] in (2, 3), "a run's processes are found through its tmux session, and only its own session", [made.stderr, hang.sessions(name), first["procs"]])
            hang._MEM.clear()   # the next pass is a new process: nothing in memory
            time.sleep(H + 0.3)
            second = hang.check(run, hang=H)
            check(second["verdict"] == "stop" and second["signs"]["cpu"]["usedS"] is not None, "the next pass reads what the last one saw, so the silence adds up across passes", second)
            pids = [int(p) for p in hang._load(run)["pids"]]
            s = hang.stop(run)
            left = subprocess.run([*hang.TMUX, "list-sessions", "-F", "#S"], capture_output=True, text=True, timeout=20).stdout.split()
            check(gone(pids) and s["sessions"] == [f"axf-{name}"] and left == [f"axf-{name}-other"], "the stop closes the run's own session and leaves the other run's", [s, left])
            hang._MEM.clear()
            check(hang._load(run) is None, "and nothing of it is remembered on the tmux server")
        finally:
            subprocess.run([*hang.TMUX, "kill-server"], capture_output=True, timeout=20)
    else:
        print("  (no tmux here: the tmux part was not run)")
    wiring()


# ── the wiring: collect, the pass's timer, the setting, the briefs ──────────────────────────────────────────────────

class Studio:
    """Build Studio, as far as collect and a pass ask it: the brake, the running builds, and reports (kept, and put on the step)."""

    def __init__(self) -> None:
        self.paused, self.builds, self.reports = False, [], []

    def control(self) -> dict:
        return {"paused": self.paused, "startable": 1, "room": 1, "cap": 3, "active": len(self.builds)}

    def running(self) -> list[dict]:
        return [b for b in self.builds if b["status"] == "building"]

    def next(self, limit: int = 1) -> list[dict]:
        return []

    def report(self, rep: dict, by: str = "") -> dict:
        self.reports.append(rep)
        b = next(x for x in self.builds if x["id"] == rep["id"])
        for r in rep.get("steps") or []:
            st = next(x for x in b["steps"] if x["id"] == r["id"])
            st.update({k: r[k] for k in ("status", "result") if k in r})
        return {"ok": True}


def wiring() -> None:
    import types
    pv1, hd = TMP / "pv1", TMP / "headless"
    (pv1 / "briefs").mkdir(parents=True)
    hd.mkdir()
    os.environ.update(AXF_PIPELINE_V1_DIR=str(pv1), AXF_HEADLESS_DIR=str(hd))
    studio, roots, launched = Studio(), {}, []
    keep = {"studio": PV.studio, "finish": PV.finish_step, "plan": launcher.launch_plan, "started": launcher.started, "stage": jam.stage_of,
            "start": jam.start, "roots": hang._roots, "hang_s": jam.HANG_S, "active": throttle.ACTIVE, "tests": hang.TESTS_MAX_S}
    PV.studio = lambda: studio
    PV.finish_step = lambda bid, sid, since, ok=True, result="", dry_run=False, by="": {
        "report": {"id": bid, "steps": [{"id": sid, "status": "done" if ok else "failed", "result": result or "done", "files": []}]}}
    launcher.launch_plan = lambda b, sid, apart=False: {"build": b["id"], "step": sid, "name": f"pv1-{b['id']}-{sid}", "worktree": str(pv1 / "worktrees" / b["id"]),
                                                        "briefFile": str(pv1 / "briefs" / f"{b['id']}-{sid}.md"), "brief": "Do the step.", "model": "opus", "modelId": "opus"}
    launcher.started = lambda wt, sid, ref=None: "abc1234"
    jam.stage_of = lambda wt, sid: "t1"
    jam.start = lambda item, sid, stage, why, since, library="": launched.append({"step": sid, "stage": stage, "why": why}) or {"name": f"pv1-{item['id']}-{sid}-{stage}"}
    hang._roots = lambda run: set(roots.get(run.name, ())) if run.pids is None else {int(x) for x in run.pids}   # the run's tmux session, stood in for
    jam.HANG_S = H

    def build(bid: str, script: str, result: str = "try 1 of 3: started on opus") -> tuple[str, Path, subprocess.Popen, list[int]]:
        """A building build of one running step whose run is this shell, in the build's worktree. → (run name, worktree, its shell, what the shell started)"""
        wt = worktree(f"pv1/worktrees/{bid}")
        name = f"pv1-{bid}-s1"
        (pv1 / "briefs" / f"{bid}-s1.md").write_text("Do the step.")
        root = spawn(wt, script)
        roots[name] = [root.pid]
        studio.builds.append({"id": bid, "title": bid, "status": "building", "steps": [{"id": "s1", "title": "step one", "status": "running", "result": result}]})
        return name, wt, root, [x for x in hang.tree([root.pid]) if x != root.pid]

    def collects(bid: str, seconds: float, until: str = "") -> list[tuple[float, dict]]:
        out, t0 = [], time.time()
        while time.time() - t0 < seconds:
            r = PV.collect(bid)
            out.append((time.time() - t0, r))
            if until and r.get(until):
                break
            time.sleep(GAP)
        return out

    def drop(bid: str) -> None:
        for b in studio.builds:
            if b["id"] == bid:
                b["status"] = "failed"
        hang.stop(hang.Run(f"pv1-{bid}-s1", pv1 / "worktrees" / bid, 0.0))

    try:
        # ── the setting, where the host reads it ────────────────────────────────────────────────────────────────────
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        import drive as DRV
        ns = types.SimpleNamespace(jam=types.SimpleNamespace(HANG_S=0), hang=hang, throttle=types.SimpleNamespace(check=None, ACTIVE=False))
        got = []
        for cfg in ({}, {"hangMinutes": 2}, {"hangMinutes": 1}, {"hangMinutes": 15}, {"hangMinutes": 30}):
            DRV.apply_settings(ns, {"settings": cfg})
            got.append(ns.jam.HANG_S)
        check(got == [300, 120, 120, 900, 1800], "apply_settings: hangMinutes is 5 by default, 2 is allowed (not less), a value Brett set (15, 30) stays", got)
        DRV.apply_settings(ns, {})
        check(ns.jam.HANG_S == 300 and keep["hang_s"] == 300, "a switch with no settings, and the host before any pass, have the 5 minute default", [ns.jam.HANG_S, keep["hang_s"]])
        row = next(x for x in json.loads((Path(__file__).resolve().parents[1] / "plugin.json").read_text())["settings"] if x["key"] == "hangMinutes")
        check(row["default"] == 5 and row["min"] == 2, "the setting on the plugin's settings page: 5 by default, 2 at the least", row)

        # ── the briefs ──────────────────────────────────────────────────────────────────────────────────────────────
        import inspect
        one = jam.with_tests("Do the step.")
        check(hang.BRIEF_LINES in one and jam.with_tests(one) == one and jam.with_tests("") == "", "a brief gets the two lines on tests, once")
        hist = [{"stage": "t1", "why": "it failed", "log": "x"}]
        check(hang.BRIEF_LINES in jam.retry_brief("Do the step.", "t2", hist, "abc") and jam.retry_brief(one, "t2", hist, "abc").count(hang.BRIEF_LINES) == 1
              and hang.BRIEF_LINES in jam.fix_brief({"id": "b"}, {"id": "s", "brief": "Do the step."}, hist, "abc", []),
              "a re-run's brief and the fix run's brief carry them too")
        check("jam.with_tests(lp[\"brief\"])" in inspect.getsource(PV.run_step), "and so does a step's first run (run_step)")

        # ── a silent run with a busy test is kept ───────────────────────────────────────────────────────────────────
        name, wt, root, kids = build("b-busy", "python3 busy.py & sleep 300")
        seen = collects("b-busy", 3 * H)
        check(all(len(r["waiting"]) == 1 and not r["retried"] and not r["finished"] for _, r in seen) and all(alive(x) for x in [root.pid, *kids]) and not launched,
              "collect: a run that writes nothing while its test is busy is kept, three hang times long, and no try is counted", [(round(t, 1), r["note"]) for t, r in seen][-2:])
        check(seen[-1][1]["waiting"][0]["quietS"] < H, "and its silence is not counted up", seen[-1][1]["waiting"][0])
        drop("b-busy")

        # ── one with nothing at all is stopped in time, everything it started with it, and takes the ladder ─────────
        name, wt, root, kids = build("b-dead", "sleep 300 & sleep 300")
        (wt / f"{name}.jsonl").write_text(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {"command": "npm test"}}]}}) + "\n")
        (wt / f"{name}.log").write_text("Running the tests.\n")
        seen = collects("b-dead", H + 6, until="retried")
        t, r = seen[-1]
        rt = (r.get("retried") or [{}])[0]
        check(rt.get("exit") == jam.HUNG_EXIT and rt.get("next") == "t2" and rt.get("hung") and H <= t <= H + 2 * GAP + 1.5 and len(seen) > 2,
              "collect: a run with nothing at all is stopped after the hang time, within two looks, and re-run as try 2", [round(t, 1), rt])
        check(gone([root.pid, *kids]), "the processes it left behind are gone", [root.pid, *kids])
        line = studio.builds[-1]["steps"][0]["result"]
        three = lambda x: "silent for 2 s" in x and "the last thing it did: Bash: npm test" in x and "it was stopped" in x  # noqa: E731
        check(three(line) and line.startswith("try 2 of 3"), "the step's line holds the three things: how long it was silent, what it was doing last, that it was stopped", line)
        check(len(launched) == 1 and three(launched[0]["why"]) and three(jam.hung_note(wt, name)) and three(jam.log_tail(wt, name)),
              "and so do the next try's reason and the last line of the run's log", [launched, jam.hung_note(wt, name)])
        check(name not in PV._WATCH and hang._load(hang.Run(name, wt, 0.0)) is None, "nothing of the stopped run is watched or remembered")
        launched.clear()
        drop("b-dead")

        # ── a paused, throttled or waiting run is not stopped, nor the moment the hold ends ─────────────────────────
        for why in ("paused", "throttled", "account"):
            bid = f"b-{why}"
            name, wt, root, kids = build(bid, "sleep 300 & sleep 300", "try 1 of 3: worker-a needs a sign-in; it runs on worker-b" if why == "account" else "try 1 of 3: started")
            studio.paused, throttle.ACTIVE = why == "paused", why == "throttled"
            seen = collects(bid, 2 * H)
            w = seen[-1][1]["waiting"][0] if seen[-1][1]["waiting"] else {}
            check(all(len(r["waiting"]) == 1 and not r["retried"] for _, r in seen) and all(alive(x) for x in [root.pid, *kids]) and not launched
                  and (why != "throttled" or w.get("throttled")) and (why != "account" or w.get("accounts") == ["worker-a"]),
                  f"collect: a dead run is not stopped while {hang.HELD[why]}, two hang times long", [(round(t, 1), r["note"]) for t, r in seen][-2:])
            studio.paused, throttle.ACTIVE = False, False
            studio.builds[-1]["steps"][0]["result"] = "try 1 of 3: started"
            after = PV.collect(bid)
            check(len(after["waiting"]) == 1 and not after["retried"] and alive(root.pid), f"nor the moment that ends ({why}): the held time does not count", after)
            if why == "paused":
                seen = collects(bid, H + 6, until="retried")
                check(seen[-1][1]["retried"] and H - GAP <= seen[-1][0] and gone([root.pid, *kids]), "a hang time later, still with nothing, it is stopped", round(seen[-1][0], 1))
                launched.clear()
            drop(bid)

        # ── the check still runs while the pass is busy with something slow ─────────────────────────────────────────
        dead, dwt, droot, dkids = build("b-slow-dead", "sleep 300 & sleep 300")
        busy, bwt, broot, bkids = build("b-slow-busy", "python3 busy.py & sleep 300")
        (dwt / f"{dead}.jsonl").write_text(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {"command": "npm test"}}]}}) + "\n")
        at_end: dict = {}
        slow = {"n": 0}

        def split_next() -> dict:   # the pass is busy with something slow (a split, a merge, GitHub): longer than the hang time
            slow["n"] += 1
            if slow["n"] == 1:
                subprocess.run(["sleep", str(H + 2.5)])
                at_end.update(deadGone=gone([droot.pid, *dkids], 0.2), busyAlive=all(alive(x) for x in [broot.pid, *bkids]), note=jam.hung_note(dwt, dead),
                              reports=len(studio.reports), launched=len(launched))
            return {}

        fake = types.SimpleNamespace(studio=lambda: studio, collect=PV.collect, next_steps=lambda bid: {"state": "wait"}, split_next=split_next,
                                     hang_timer=lambda: PV.hang_timer(GAP))
        n0 = len(studio.reports)
        out = driver.drive(fake)
        check(slow["n"] == 1 and at_end.get("deadGone") and three(at_end.get("note") or ""),
              "while the pass is busy with something slow, its own timer stops a dead run, everything it started with it, and leaves the step's line in its log", at_end)
        check(at_end.get("busyAlive") and all(alive(x) for x in [broot.pid, *bkids]) and not jam.hung_note(bwt, busy), "and a working run beside it is left alone")
        check(at_end.get("reports") == n0 and at_end.get("launched") == 0, "the timer reports nothing and starts no try: that is the pass's", at_end)
        check(not [t for t in threading.enumerate() if t.name == "axf-pipeline-hang-check"], "the timer ends with the pass")
        r = PV.collect("b-slow-dead")   # the next pass
        rt = (r.get("retried") or [{}])[0]
        check(rt.get("exit") == jam.HUNG_EXIT and rt.get("next") == "t2" and len(launched) == 1 and three(launched[0]["why"]),
              "the next pass reads the stop from the run's log and sends the step up the ladder, once", [r, launched, out.get("did")])
        launched.clear()
        drop("b-slow-dead"), drop("b-slow-busy")
        check(gone([broot.pid, *bkids]), "(the working run is stopped at the end of its test)")

        # ── a run that ended its turn while its own tests go on ─────────────────────────────────────────────────────
        name, wt, root, kids = build("b-tests", "python3 busy.py & exec sleep 300")
        first = PV.collect("b-tests")
        root.kill()   # the run ends its turn; its test goes on, handed to init
        root.wait()
        (hd / "events.jsonl").write_text(json.dumps({"event": "session-end", "name": name, "exit": 0, "kind": "ok",
                                                     "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}) + "\n")
        seen = collects("b-tests", H + 1)
        w = seen[-1][1]["waiting"][0] if seen[-1][1]["waiting"] else {}
        check(len(first["waiting"]) == 1 and len(kids) == 1 and all(len(r["waiting"]) == 1 and not r["retried"] and not r["finished"] for _, r in seen)
              and w.get("tests") and alive(kids[0]) and not launched and studio.builds[-1]["steps"][0]["status"] == "running",
              "collect: a run that ended its turn while its own tests go on is waited for: not collected, no failed try", [(round(t, 1), r["note"]) for t, r in seen][-2:])
        hang.TESTS_MAX_S = 1.0   # their own limit (20 minutes), shortened
        r = PV.collect("b-tests")
        f = (r.get("finished") or [{}])[0]
        check(f.get("status") == "done" and f.get("exit") == 0 and "limit" in f.get("left", "") and gone(kids) and not launched,
              "past their own limit they are stopped and the run is read as it ended (done), still no failed try", r)
        check(hang.TESTS_MAX_S == 1.0 and keep["tests"] == 20 * 60, "(that limit is 20 minutes)")
    finally:
        PV.studio, PV.finish_step, launcher.launch_plan, launcher.started, jam.stage_of = keep["studio"], keep["finish"], keep["plan"], keep["started"], keep["stage"]
        jam.start, hang._roots, jam.HANG_S, throttle.ACTIVE, hang.TESTS_MAX_S = keep["start"], keep["roots"], keep["hang_s"], keep["active"], keep["tests"]
        PV._WATCH.clear()


try:
    main()
finally:
    for p in started:
        try:
            os.killpg(p.pid, 9)
        except (ProcessLookupError, PermissionError):
            pass
    for name in list(hang._MEM):
        hang.stop(hang.Run(name, TMP / "none", 0.0, ()))
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_hang.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
