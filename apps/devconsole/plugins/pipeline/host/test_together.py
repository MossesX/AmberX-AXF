"""Putting steps together: joined as each ends, clashes counted, nothing held up (host/together.py).

    python3 apps/devconsole/plugins/pipeline/host/test_together.py

On a small git repository in a temp folder, with a build's worktree and a copy per step made the way the pipeline
makes them. No console, no GitHub, no model: the Fable run is a stand-in (a function, or a shell command for the
put-ins that run in a process of their own). Fails when:
- two steps that changed different parts of one file are not put together by git alone, or wait for each other
- the same line changed twice is not handed to the Fable run with both changes and what each was for, or the step is
  built again from the start (a re-run is started, a clash ref is made)
- three steps ending in the same minute are not put in one after another, or a line of anyone's work is lost
- start_put_in does not return at once while a join is still running, or the pass (`bring`) waits for it
- a clash is not counted on its file, with how it was joined
- a failed join leaves the build's branch or folder anything but exactly as it was, or the step is built again
- a running step's copy does not get the newest work, loses its uncommitted work, or is told the work that came in
  is its own
- parts_ready names a step that is not in the build's branch, or leaves out one that is
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
TMP = Path(tempfile.mkdtemp(prefix="pv-together-"))
SCR, PV1 = TMP / "repo", TMP / "pv1"
os.environ.update(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t",
                  AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_CLASHES=str(TMP / "clashes.json"),
                  AXF_PIPELINE_JOINER="off", AXF_PIPELINE_WAKE="")
os.environ.pop("AXF_PIPELINE_SPLITTER", None)

from host import clashes, launcher, together  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def sh(*xs: str, cwd: Path = SCR) -> str:
    return subprocess.run(["git", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


BASE = "".join(f"line {i}\n" for i in range(1, 31))
CALC = "A = 1\n" + "".join(f"# {i}\n" for i in range(2, 30)) + "B = 1\n"
CALC_TEST = ("import pathlib, sys\n"
             "t = pathlib.Path(__file__).with_name('calc.py').read_text()\n"
             "sys.exit(1 if ('A = 2' in t and 'B = 2' in t) else 0)\n")

SCR.mkdir()
(PV1 / "worktrees").mkdir(parents=True)
sh("init", "-q", "-b", "main")
(SCR / "app.py").write_text(BASE)
(SCR / "other.py").write_text("x = 1\n")
(SCR / "lib").mkdir()
(SCR / "lib/calc.py").write_text(CALC)
(SCR / "lib/test_calc.py").write_text(CALC_TEST)
sh("add", "-A")
sh("commit", "-q", "-m", "base")


def build(bid: str, steps: list[tuple[str, str, list[str]]]) -> dict:
    """A build as the pipeline has it on the host: its worktree on its branch, and a copy per step."""
    sh("worktree", "add", "-q", "-b", together.build_branch(bid), str(together.build_dir(bid)), "main")
    item = {"id": bid, "steps": [{"id": sid, "title": title, "text": f"What {sid} is for: {title}.", "files": files, "status": "running"} for sid, title, files in steps]}
    for st in item["steps"]:
        together.make(bid, st["id"])
    return item


def edit(bid: str, sid: str, f: str, old: str, new: str) -> None:
    p = together.step_dir(bid, sid) / f
    t = p.read_text()
    assert old in t, (f, old)
    p.write_text(t.replace(old, new, 1))


def head(bid: str) -> str:
    return sh("rev-parse", together.build_branch(bid))


def text(bid: str, f: str = "app.py") -> str:
    return (together.build_dir(bid) / f).read_text()


def held(fn, *a, **k) -> str:
    """What a call that must raise RuntimeError says ('' when it did not raise)."""
    try:
        fn(*a, **k)
    except RuntimeError as e:
        return str(e) or "raised"
    return ""


def bring(b: dict, sid: str) -> dict:
    """The pass's call, on a busy machine: the put-in it starts is given time to end (the pass itself gives GRACE_S)."""
    return together.bring(b, sid, 60)


started: list = []
launcher.start_step = lambda plan: started.append(plan) or (_ for _ in ()).throw(RuntimeError("a step was started again"))   # noqa: E731


# ── 1. two steps in one file, different parts: both start in their own copy, git joins them, nothing waits ──────────
print("two steps in one file, different parts")
b = build("b1", [("s1", "Change the top", ["app.py"]), ("s2", "Change the end", ["app.py"])])
check(together.apart(b, ["s1"], True) and together.apart(b, ["s1", "s2"], False) and not together.apart({"id": "x", "steps": [{"id": "a"}]}, ["a"], True),
      "every step of a build with more than one step gets a copy of its own, whatever files it names or round it was put in")
check(together.step_dir("b1", "s1").is_dir() and together.step_dir("b1", "s2").is_dir(), "both steps on the same file have their copy at the same time")
edit("b1", "s1", "app.py", "line 2\n", "line 2 by step one\n")
edit("b1", "s2", "app.py", "line 29\n", "line 29 by step two\n")
r1 = bring(b, "s1")
r2 = bring(b, "s2")
check(r1["state"] == "in" and r2["state"] == "in" and r2["how"] == "git", "git puts them together by itself", [r1, r2])
check("line 2 by step one" in text("b1") and "line 29 by step two" in text("b1"), "both changes are in the build's folder", text("b1"))
check(together.clash_counts(b) == {"app.py": 1} and clashes.for_build("b1") == {"app.py": 1}, "the file both changed is counted once on the build", together.clash_counts(b))
check(together.clashes("s1") == 0 and together.clashes("s2") == 0 and not started, "no step ran again")
pr = together.parts_ready(b)
check(pr["steps"] == ["s1", "s2"] and pr["all"] and pr["ready"] and pr["head"] == head("b1") and not pr["left"], "parts_ready: both parts are in and can be pushed", pr)

# the tests of just the files both changed are asked for (a stand-in remembers)
b = build("b1t", [("t1", "Top", ["app.py"]), ("t2", "End", ["app.py", "other.py"])])
edit("b1t", "t1", "app.py", "line 2\n", "line 2 T1\n")
edit("b1t", "t2", "app.py", "line 29\n", "line 29 T2\n")
edit("b1t", "t2", "other.py", "x = 1", "x = 2")
asked: list = []
for sid in ("t1", "t2"):   # both ended in the same pass
    together.start_put_in(b, sid, run_tests=lambda files: asked.append(list(files)) or True)
for sid in ("t1", "t2"):
    together.wait_put_in("b1t", sid, 30)
check(asked == [["app.py"]], "the tests of just the file both changed are run, and only when a file was changed by both", asked)
check(bring(b, "t2")["state"] == "in" and "x = 2" in text("b1t", "other.py"), "and the pass reads it as in")

# ── 2. the same line changed twice: a short Fable run joins it, the step is not built again ─────────────────────────
print("the same line changed twice")
b = build("b2", [("u1", "Rename line 5 to five", ["app.py"]), ("u2", "Make line 5 loud", ["app.py"])])
edit("b2", "u1", "app.py", "line 5\n", "line five\n")
edit("b2", "u2", "app.py", "line 5\n", "LINE 5\n")
check(bring(b, "u1")["state"] == "in", "the first one is in")
asks: list = []


def fable(ask: dict) -> str:
    asks.append(ask)
    return ask["ours"].replace("line five\n", "LINE FIVE\n")


done: list = []
got = together.start_put_in(b, "u2", run_fable=fable, on_done=done.append)
check(got["started"] and got["how"] == "thread" and together.wait_put_in("b2", "u2", 30), "the put-in ran in the background", got)
a = asks[0] if asks else {}
check(len(asks) == 1 and a.get("file") == "app.py" and "+line five" in a.get("ours_diff", "") and "+LINE 5" in a.get("theirs_diff", "")
      and a.get("step", {}).get("title") == "Make line 5 loud" and "What u2 is for" in a.get("step", {}).get("text", "")
      and [x["id"] for x in a.get("before", [])] == ["u1"] and "Rename line 5 to five" in a.get("prompt", ""),
      "the Fable run got both changes and what each was for", {k: a.get(k) for k in ("file", "step", "before")})
r = bring(b, "u2")
check(r["state"] == "in" and r["how"] == "fable" and "LINE FIVE\n" in text("b2") and "line 5\n" not in text("b2"), "its answer is the joined file, on the build's branch", [r, text("b2")[:80]])
check(clashes.for_build("b2") == {"app.py": 1} and "fable" in (TMP / "clashes.json").read_text(), "the clash is counted on its file, joined by Fable", clashes.for_build("b2"))
check(not started and together.clashes("u2") == 0 and not sh("for-each-ref", "refs/pv1-clash/"), "the step was not built again from the start")
check(len(done) == 1 and done[0]["ok"], "the caller is told when the put-in ends", done)

# the same, in a process of its own (what the pass starts), the Fable run a command
b = build("b2p", [("v1", "Five", ["app.py"]), ("v2", "Loud", ["app.py"])])
edit("b2p", "v1", "app.py", "line 5\n", "line five\n")
edit("b2p", "v2", "app.py", "line 5\n", "LINE 5\n")
bring(b, "v1")
joiner = TMP / "joiner.py"
joiner.write_text("import sys\np = sys.stdin.read()\nopen(sys.argv[1], 'w').write(p)\nprint('```python')\n"
                  "print(''.join(f'line {i}\\n' if i != 5 else 'LINE FIVE\\n' for i in range(1, 31)), end='')\nprint('```')\n")
os.environ.update(AXF_PIPELINE_JOINER=f"{sys.executable} {joiner} {TMP / 'prompt.txt'}", AXF_PIPELINE_WAKE=f"touch {TMP / 'woke'}")
t0 = time.monotonic()
got = together.start_put_in(b, "v2")
took = time.monotonic() - t0
check(got["started"] and got["how"] == "process" and took < 2, "the pass's put-in is a process of its own and starts at once", [got, took])
check(together.wait_put_in("b2p", "v2", 60) and bring(b, "v2").get("how") == "fable" and text("b2p") == BASE.replace("line 5\n", "LINE FIVE\n"),
      "the process joined it with the short run's answer (the fence around it taken off)", text("b2p")[:80])
check("What v2 is for" in (TMP / "prompt.txt").read_text() and "What v1 is for" in (TMP / "prompt.txt").read_text(), "the run's prompt says what each step was for")
for _ in range(100):
    if (TMP / "woke").exists():
        break
    time.sleep(0.05)
check((TMP / "woke").exists(), "the end of a put-in wakes the driver (AXF_PIPELINE_WAKE)")
os.environ.update(AXF_PIPELINE_JOINER="off", AXF_PIPELINE_WAKE="")

# ── 3. three ending in the same minute: one after another, nothing of anyone's work lost ────────────────────────────
print("three ending in the same minute")
b = build("b3", [("w1", "One", ["app.py"]), ("w2", "Two", ["app.py"]), ("w3", "Three", ["app.py", "new.py"])])
edit("b3", "w1", "app.py", "line 3\n", "line 3 W1\n")
edit("b3", "w2", "app.py", "line 15\n", "line 15 W2\n")
edit("b3", "w3", "app.py", "line 27\n", "line 27 W3\n")
(together.step_dir("b3", "w3") / "new.py").write_text("made = 'w3'\n")
inside, most = [0], [0]


def slow(files: list) -> bool:
    inside[0] += 1
    most[0] = max(most[0], inside[0])
    time.sleep(0.4)
    inside[0] -= 1
    return True


t0 = time.monotonic()
gots = [together.start_put_in(b, sid, run_tests=slow) for sid in ("w1", "w2", "w3")]
took = time.monotonic() - t0
check(all(g["started"] for g in gots) and took < 1.5, "all three put-ins start at once, none waits for another to be done", [gots, took])
check(all(together.wait_put_in("b3", sid, 60) for sid in ("w1", "w2", "w3")), "all three end")
t = text("b3")
check(all(x in t for x in ("line 3 W1", "line 15 W2", "line 27 W3")) and (together.build_dir("b3") / "new.py").read_text() == "made = 'w3'\n"
      and len(t.splitlines()) == 30, "every line of all three is there, nothing lost", t)
check(most[0] == 1, "they were put in one after another, never two at once", most)
check(len(sh("log", "--merges", "--format=%s", f"main..{together.build_branch('b3')}").splitlines()) == 3
      and all(sh("for-each-ref", together.in_ref(s)) for s in ("w1", "w2", "w3")), "three joins on the build's branch, one per step")
check(clashes.for_build("b3") == {"app.py": 2}, "the second and the third each count one clash on the file", clashes.for_build("b3"))
check(all(together.bring(b, s)["state"] == "in" for s in ("w1", "w2", "w3")) and together.parts_ready(b)["all"], "and the pass reads all three as in")

# ── 4. start_put_in returns at once while a join is still running; the pass is not held up ──────────────────────────
print("start_put_in returns at once")
b = build("b4", [("x1", "First", ["app.py"]), ("x2", "Second", ["app.py"]), ("x3", "Elsewhere", ["other.py"])])
edit("b4", "x1", "app.py", "line 8\n", "line eight\n")
edit("b4", "x2", "app.py", "line 8\n", "LINE 8\n")
edit("b4", "x3", "other.py", "x = 1", "x = 3")
bring(b, "x1")
gate, entered = threading.Event(), threading.Event()


def waits(ask: dict) -> str:
    entered.set()
    gate.wait(30)
    return ask["ours"].replace("line eight\n", "LINE EIGHT\n")


t0 = time.monotonic()
got = together.start_put_in(b, "x2", run_fable=waits)
took = time.monotonic() - t0
check(got["started"] and took < 1, "start_put_in returns at once", [got, took])
check(entered.wait(20) and together.putting("b4", "x2"), "the join is still running")
again_ = together.start_put_in(b, "x2", run_fable=waits)
check(again_ == {"started": False, "going": True, "note": again_.get("note")}, "the same step is not put in twice at once", again_)
t0 = time.monotonic()
why = held(together.bring, b, "x2")
check("background" in why and time.monotonic() - t0 < 1, "the pass does not wait for it: the step is listed as waiting", why)
t0 = time.monotonic()
got3 = together.start_put_in(b, "x3", run_tests=lambda files: True)
check(got3["started"] and time.monotonic() - t0 < 1, "another step's put-in starts at once too, behind it", got3)
pr = together.parts_ready(b)
check(pr["steps"] == ["x1"] and pr["putting"] == ["x2", "x3"] and pr["ready"] and not pr["all"] and pr["head"] == head("b4"),
      "parts_ready: the finished part can be pushed for checks before the last step is done", pr)
gate.set()
check(together.wait_put_in("b4", "x2", 30) and together.wait_put_in("b4", "x3", 30), "both end once the run answers")
check("LINE EIGHT" in text("b4") and "x = 3" in text("b4", "other.py") and together.parts_ready(b)["all"], "and both are in", text("b4")[:120])

# ── 5. a failed join leaves the build's branch as it was; the step is not built again ───────────────────────────────
print("a failed join")
b = build("b5", [("y1", "First", ["app.py"]), ("y2", "Second", ["app.py"])])
edit("b5", "y1", "app.py", "line 9\n", "line nine\n")
edit("b5", "y2", "app.py", "line 9\n", "LINE 9\n")
bring(b, "y1")
was, was_text = head("b5"), text("b5")
together.start_put_in(b, "y2", run_fable=lambda ask: None)
together.wait_put_in("b5", "y2", 30)
last = together.results("y2")[-1]
kept = sh("rev-parse", together.step_branch("b5", "y2"))
check(not last["ok"] and last["how"] == "failed" and last["try"] == 1 and last["clashed"] == ["app.py"] and last["kept"] == kept, "the put-in says it failed, and why", last)
check(head("b5") == was and text("b5") == was_text and not sh("status", "--porcelain", "--untracked-files=no", cwd=together.build_dir("b5")),
      "the build's branch and folder are exactly as they were")
check(sh("rev-parse", together.kept_ref("y2")) == kept and "LINE 9" in sh("show", f"{kept}:app.py"), "the step's work is kept")
check(clashes.for_build("b5") == {"app.py": 1} and '"failed": 1' in (TMP / "clashes.json").read_text(), "the clash is counted on its file as failed", clashes.for_build("b5"))
why2 = held(together.bring, b, "y2", 30)   # the pass: a put-in of its own (the Fable run is off), tried again
check("2 of 3" in why2 and "not built again" in why2 and head("b5") == was, "the pass tries the join again, never the step", why2)
c = together.bring(b, "y2", 30)
check(len([r for r in together.results("y2") if r.get("try")]) == 3 and bring(b, "y2") == c, "three put-ins were tried, and no fourth", together.results("y2"))
check(c["state"] == "clash" and c["files"] == ["app.py"] and c["with"] == ["y1"] and c["kept"] == kept and c["base"] == was, "after three put-ins the pass is told it cannot be joined", c)
lim = None
try:
    together.again(b, "y2", c, "")
except RuntimeError as e:
    lim = e
check(lim is not None and getattr(lim, "limit", False) and "not built again" in str(lim), "and the step is failed with the reason, not run again", lim)
check(not started and together.clashes("y2") == 0 and head("b5") == was and text("b5") == was_text and clashes.for_build("b5") == {"app.py": 1},
      "no run was started, the branch never moved, and the failed clash is counted once", [started, clashes.for_build("b5")])
check(together.parts_ready(b)["steps"] == ["y1"] and together.parts_ready(b)["left"] == ["y2"], "parts_ready leaves the step that is not in out", together.parts_ready(b))
# new work on the step (a person or a fix put it right): it is put in again like any other
edit("b5", "y2", "app.py", "LINE 9\n", "line 9\n")
(together.step_dir("b5", "y2") / "y2.py").write_text("ok = True\n")
r = together.bring(b, "y2", 30)
check(r["state"] == "in" and (together.build_dir("b5") / "y2.py").is_file() and "line nine" in text("b5"), "work that no longer clashes goes in", r)

# ── 6. tests of the joined files fail though git joined them: the Fable run puts it right ───────────────────────────
print("git joins it, the joined files' tests fail")
b = build("b6", [("z1", "A is two", ["lib/calc.py"]), ("z2", "B is two", ["lib/calc.py"])])
edit("b6", "z1", "lib/calc.py", "A = 1\n", "A = 2\n")
edit("b6", "z2", "lib/calc.py", "B = 1\n", "B = 2\n")
b["steps"][1]["status"] = "done"   # its run has ended too: it is joined at its own put-in, with the tests
bring(b, "z1")
asks = []


def fix(ask: dict) -> str:
    asks.append(ask)
    return CALC.replace("A = 1\n", "A = 2\n").replace("B = 1\n", "B = 3\n")


together.start_put_in(b, "z2", run_fable=fix)
together.wait_put_in("b6", "z2", 90)
r = together.results("z2")[-1]
check(r["ok"] and r["how"] == "fable" and len(asks) == 1 and "tests" in asks[0]["why"] and "B = 3" in text("b6", "lib/calc.py"),
      "the real tests of just that file ran (one minute at most), and the Fable run joined what git got wrong", [r, [a["why"] for a in asks]])
check('"fable": 1' in (TMP / "clashes.json").read_text().split('"b6"')[1], "counted as joined by Fable")

# ── 7. every running step still sees the newest work, without being stopped ─────────────────────────────────────────
print("the newest work in the running steps' copies")
b = build("b7", [("r1", "Runs long", ["app.py"]), ("r2", "Ends first", ["app.py", "other.py"]), ("r3", "Far away", ["lib/calc.py"])])
since = sh("rev-parse", "HEAD", cwd=together.step_dir("b7", "r1"))
edit("b7", "r1", "app.py", "line 20\n", "line 20 R1 not committed\n")
(together.step_dir("b7", "r1") / "r1.py").write_text("mine = 1\n")
edit("b7", "r3", "lib/calc.py", "A = 1\n", "A = 5\n")
edit("b7", "r2", "app.py", "line 4\n", "line 4 R2\n")
edit("b7", "r2", "other.py", "x = 1", "x = 22")
r = bring(b, "r2")
res = together.results("r2")[-1]
c1 = (together.step_dir("b7", "r1") / "app.py").read_text()
check(r["state"] == "in" and [x["step"] for x in res["refreshed"]] == ["r1"] and res["refreshed"][0]["ok"], "the running step it touches is refreshed, the one it does not touch is left alone", res["refreshed"])
check("line 4 R2" in c1 and "line 20 R1 not committed" in c1 and (together.step_dir("b7", "r1") / "other.py").read_text() == "x = 22\n"
      and (together.step_dir("b7", "r1") / "r1.py").is_file(), "its copy has the newest work and all of its own uncommitted work", c1[:200])
check((together.step_dir("b7", "r3") / "other.py").read_text() == "x = 1\n" and "A = 5" in (together.step_dir("b7", "r3") / "lib/calc.py").read_text(), "the far-away step's copy is untouched")
own = launcher.own_changes(together.step_dir("b7", "r1"), since, "b7")
check(own == {"app.py", "r1.py"}, "what came in is not taken for the running step's own work (its file check)", own)
b["steps"][1]["status"] = "done"
r = bring(b, "r1")
check(r["state"] == "in" and "line 20 R1 not committed" in text("b7") and "line 4 R2" in text("b7") and len(text("b7").splitlines()) == 30, "and it goes in at its end with nothing lost", r)

# ── 8. clean up: nothing of a build is left ─────────────────────────────────────────────────────────────────────────
b5 = {"id": "b5", "steps": [{"id": "y1"}, {"id": "y2"}]}
check(any("pv1-join/y2" in m for m in together.markers(b5)) and together.markers(b), "a build's put-in refs are listed", together.markers(b5))
together.clear_build(b5)
together.clear_build(b)
check(together.markers(b5) == [] and together.markers(b) == [], "and clearing a build removes every one of them", [together.markers(b5), together.markers(b)])
check(sorted(x.name for x in PV1.iterdir()) == ["worktrees"], "the pipeline's folder holds only build workspace: no data file of this module's", [x.name for x in PV1.iterdir()])
check(not [w for w in sh("worktree", "list").splitlines() if "pv1-join-" in w], "no join left a worktree of its own behind")

shutil.rmtree(TMP, ignore_errors=True)
print(f"{passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
