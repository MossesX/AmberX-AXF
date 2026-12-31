"""Steps on the same file run side by side, and are put together by themselves (host/join.py).

    python3 apps/devconsole/plugins/pipeline/host/test_join.py

On real small git repositories made in a temp folder. No console, no GitHub, no model: the Fable run is a stand-in
that returns a joined text, the tests are a stand-in that remembers what it was asked. Fails when:
- two steps that changed different parts of one file are not put together by git alone, or the tests are not asked
  for just the files both changed
- the same line changed twice is not handed to the Fable run with both changes and what each was for, or its answer
  is not taken as the joined file
- three steps ending in the same minute are not put in one after another, or one of them is lost
- a line any step added is missing from the result
- bring_in loses or changes a running step's uncommitted work, or leaves the copy changed when it could not be done
- a failed join leaves the build's branch (or the build's folder) anything but exactly as it was
- a join leaves a worktree of its own behind
- touches / who_to_refresh name the wrong steps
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
os.environ.update(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")

from host import join  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="pv-join-"))
fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def sh(*xs: str, cwd: Path) -> str:
    return subprocess.run(["git", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


BASE = "".join(f"line {i}\n" for i in range(1, 31))
BUILD = "claude/pv1-b1"


def repo(name: str, checked_out: bool = False) -> Path:
    """A small repository: main with app.py (30 lines) and the build's branch off it. `checked_out` = the build's
    branch is checked out in the repository's folder (as in the build's own worktree); else the folder stays on main."""
    r = TMP / name
    r.mkdir()
    sh("init", "-q", "-b", "main", cwd=r)
    (r / "app.py").write_text("".join(f"x{i} = {i}\n" for i in range(1, 31)))
    (r / "words.txt").write_text(BASE)
    (r / "_claude" / "memory").mkdir(parents=True)
    (r / "_claude" / "memory" / "STATUS.md").write_text("# Status\n\n- start\n")
    sh("add", "-A", cwd=r)
    sh("commit", "-qm", "base", cwd=r)
    sh("branch", BUILD, cwd=r)
    if checked_out:
        sh("checkout", "-q", BUILD, cwd=r)
    return r


def step_copy(r: Path, sid: str) -> Path:
    """A step's own copy: a worktree on its own branch off the build's branch as it stands."""
    wt = TMP / f"{r.name}-step-{sid}"
    sh("worktree", "add", "-q", "-b", f"{BUILD}-step-{sid}", str(wt), BUILD, cwd=r)
    return wt


def edit(wt: Path, f: str, old: str, new: str, commit: str | None = None) -> None:
    p = wt / f
    text = p.read_text()
    assert old in text, (f, old)
    p.write_text(text.replace(old, new, 1))
    if commit:
        sh("add", "-A", cwd=wt)
        sh("commit", "-qm", commit, cwd=wt)


def at(r: Path, f: str, rev: str = BUILD) -> str:
    return sh("show", f"{rev}:{f}", cwd=r) + "\n"


def tip(r: Path, name: str = BUILD) -> str:
    return sh("rev-parse", name, cwd=r)


def copies(r: Path) -> int:
    return len([x for x in sh("worktree", "list", "--porcelain", cwd=r).splitlines() if x.startswith("worktree ")])


class Tests:
    """A stand-in for the tests of just the joined files: remembers what it was asked, answers what it is told."""

    def __init__(self, ok: bool = True):
        self.ok, self.asked, self.inside, self.most = ok, [], 0, 0
        self.seen: list[str] = []

    def __call__(self, files, worktree):
        self.inside += 1
        self.most = max(self.most, self.inside)
        self.asked.append(list(files))
        self.seen.append((Path(worktree) / files[0]).read_text() if files else "")
        time.sleep(0.05)
        self.inside -= 1
        return self.ok


A = {"id": "a1", "title": "Rename the first value", "text": "x2 becomes the width.", "files": ["app.py"]}
B = {"id": "b1", "title": "Double the last value", "text": "x29 is doubled.", "files": ["app.py"]}
C = {"id": "c1", "title": "Add a middle value", "text": "x15 becomes 150.", "files": ["app.py"]}

try:
    # ── 1. two steps in one file, different parts: git alone, the tests of just that file ────────────────────────────
    r = repo("r1", checked_out=True)
    wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
    edit(wa, "app.py", "x2 = 2\n", "x2 = 2\nwidth = x2  # step a\n", "a")
    (wa / "only_a.txt").write_text("a\n")
    sh("add", "-A", cwd=wa); sh("commit", "-qm", "a2", cwd=wa)  # noqa: E702
    edit(wb, "app.py", "x29 = 29\n", "x29 = 58  # step b\n", "b")
    t = Tests()
    ra = join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [], run_tests=t)
    check(ra["ok"] and ra["how"] == "git" and ra["files"] == [] and ra["clashed"] == [], "the first step is put in by git", ra)
    check(t.asked == [], "no file both changed: no tests are asked for", t.asked)
    n0 = copies(r)
    rb = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], run_fable=lambda ask: 1 / 0, run_tests=t)
    check(rb["ok"] and rb["how"] == "git" and rb["files"] == ["app.py"] and rb["clashed"] == [], "different parts of one file: git puts them together by itself", rb)
    check(t.asked == [["app.py"]], "the tests are asked for just the file both changed", t.asked)
    check("width = x2  # step a" in t.seen[0] and "x29 = 58  # step b" in t.seen[0], "the tests run on the joined file", t.seen)
    got = at(r, "app.py")
    check("width = x2  # step a\n" in got and "x29 = 58  # step b\n" in got, "nothing lost: both steps' lines are on the build's branch", got)
    check((r / "app.py").read_text() == got and (r / "only_a.txt").is_file(), "the build's own folder follows its branch")
    check(sh("status", "--porcelain", cwd=r) == "", "the build's folder is clean afterwards", sh("status", "--porcelain", cwd=r))
    check(copies(r) == n0, "the join's own worktree is gone afterwards", sh("worktree", "list", cwd=r))
    check(tip(r, "refs/pv1-in/b1") == tip(r) == rb["commit"], "the join commit is kept under refs/pv1-in/<step>")
    check("Pv1-Step: b1" in sh("log", "-1", "--format=%B", BUILD, cwd=r), "the join commit names its step")
    again = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], run_tests=t)
    check(again["ok"] and tip(r) == rb["commit"], "putting a step in twice changes nothing", again)

    # ── 2. the same line changed twice: a short Fable run gets both changes and what each was for ────────────────────
    r = repo("r2")
    wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
    edit(wa, "app.py", "x10 = 10\n", "x10 = 10 + width  # step a\n", "a")
    edit(wb, "app.py", "x10 = 10\n", "x10 = 10 * 2  # step b\n", "b")
    edit(wb, "words.txt", "line 3\n", "line 3 by b\n", "b words")
    join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [])
    before = tip(r)
    asks: list[dict] = []
    JOINED = at(r, "app.py", "main").replace("x10 = 10\n", "x10 = (10 + width) * 2  # step a and step b\n")

    def fable(ask):
        asks.append(ask)
        return JOINED

    t = Tests()
    rb = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], run_fable=fable, run_tests=t)
    check(rb["ok"] and rb["how"] == "fable" and rb["clashed"] == ["app.py"] and rb["files"] == ["app.py"], "the same line changed twice: joined by the Fable run", rb)
    check(len(asks) == 1 and asks[0]["file"] == "app.py", "the Fable run is asked once, for the file that clashed", [a.get("file") for a in asks])
    k = asks[0] if asks else {"ours_diff": "", "theirs_diff": "", "step": {}, "before": [], "prompt": "", "markers": "", "base": ""}
    check("+x10 = 10 + width  # step a" in k["ours_diff"] and "-x10 = 10\n" in k["ours_diff"] and "step b" not in k["ours_diff"], "it got the first change, as a diff against the common base", k["ours_diff"])
    check("+x10 = 10 * 2  # step b" in k["theirs_diff"] and "-x10 = 10\n" in k["theirs_diff"] and "step a" not in k["theirs_diff"], "it got the second change, as a diff against the common base", k["theirs_diff"])
    check(k["step"] == {"id": "b1", "title": B["title"], "text": B["text"]}, "it got what this step was for (title and text)", k["step"])
    check(k["before"] == [{"id": "a1", "title": A["title"], "text": A["text"]}], "it got what the step put in before it was for", k["before"])
    check("x10 = 10\n" in k["base"] and "<<<<<<< " in k["markers"], "it got the file before either change and as git left it")
    p = k["prompt"]
    check(all(x in p for x in (A["title"], A["text"], B["title"], B["text"], "+x10 = 10 + width  # step a", "+x10 = 10 * 2  # step b")), "the ready prompt holds both changes and what each was for", p)
    check(at(r, "app.py") == JOINED, "its answer is taken as the joined file", at(r, "app.py"))
    check("line 3 by b\n" in at(r, "words.txt"), "the rest of the step's work came in with it")
    check(t.asked == [["app.py"]] and "step a and step b" in t.seen[0], "the tests run on the joined file afterwards", t.asked)
    check(len(sh("log", "-1", "--format=%P", BUILD, cwd=r).split()) == 2 and sh("merge-base", "--is-ancestor", f"{BUILD}-step-b1", BUILD, cwd=r) == "", "the join is a real merge of the step's branch (it is not built again)")
    check(before != tip(r) and copies(r) == 3, "the branch moved and no worktree is left behind", sh("worktree", "list", cwd=r))

    # ── 3. a failed join leaves the branch as it was ─────────────────────────────────────────────────────────────────
    for label, kw in (("no Fable run given", {}),
                      ("the Fable run gives nothing", {"run_fable": lambda ask: None}),
                      ("the Fable run breaks", {"run_fable": lambda ask: 1 / 0}),
                      ("the Fable run leaves merge markers", {"run_fable": lambda ask: ask["markers"]}),
                      ("the Fable run's file does not compile", {"run_fable": lambda ask: "def (:\n"}),
                      ("the tests of the joined file fail", {"run_fable": lambda ask: ask["theirs"], "run_tests": Tests(ok=False)})):
        r = repo("r3-" + str(abs(hash(label)) % 10**8), checked_out=True)
        wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
        edit(wa, "app.py", "x10 = 10\n", "x10 = 11  # step a\n", "a")
        edit(wb, "app.py", "x10 = 10\n", "x10 = 12  # step b\n", "b")
        join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [])
        before, b_before, n0 = tip(r), tip(r, f"{BUILD}-step-b1"), copies(r)
        res = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], **kw)
        check(res["ok"] is False and res["how"] == "failed" and res["clashed"] == ["app.py"] and res["note"], f"{label}: the join fails and says why", res)
        check(tip(r) == before and sh("status", "--porcelain", cwd=r) == "" and (r / "app.py").read_text() == at(r, "app.py"),
              f"{label}: the build's branch and folder are exactly as they were", sh("status", "--porcelain", cwd=r))
        check(tip(r, f"{BUILD}-step-b1") == b_before and "x10 = 12  # step b" in (wb / "app.py").read_text(), f"{label}: the step's own work is still there")
        check(copies(r) == n0 and subprocess.run(["git", "rev-parse", "--verify", "-q", "refs/pv1-in/b1"], cwd=r, capture_output=True).returncode != 0,
              f"{label}: nothing is left behind")

    # git joins it alone but the tests of the joined files fail: the Fable run is asked, with why
    r = repo("r3b")
    wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
    edit(wa, "app.py", "x2 = 2\n", "x2 = 22  # step a\n", "a")
    edit(wb, "app.py", "x29 = 29\n", "x29 = x2 + 27  # step b\n", "b")
    join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [])
    asks = []

    class Once(Tests):
        def __call__(self, files, worktree):
            super().__call__(files, worktree)
            return len(self.asked) > 1

    def fix(ask):
        asks.append(ask)
        return ask["markers"].replace("x29 = x2 + 27  # step b", "x29 = 29  # step b, x2 moved")

    res = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], run_fable=fix, run_tests=Once())
    check(res["ok"] and res["how"] == "fable" and res["clashed"] == [] and res["files"] == ["app.py"], "git's own join fails its tests: the Fable run joins it, the step is not built again", res)
    check(len(asks) == 1 and "tests" in asks[0]["why"] and "x2 = 22  # step a" in asks[0]["markers"] and "x29 = x2 + 27" in asks[0]["markers"], "it is told why and gets git's joined file", asks and asks[0]["why"])
    check("x29 = 29  # step b, x2 moved\n" in at(r, "app.py") and "x2 = 22  # step a\n" in at(r, "app.py"), "its answer is on the build's branch")

    # ── 4. three ending in the same minute: one after another, none lost ─────────────────────────────────────────────
    r = repo("r4", checked_out=True)
    steps = {"a1": (A, "x2 = 2\n", "x2 = 2\nfrom_a = 1  # step a\n"), "b1": (B, "x29 = 29\n", "x29 = 29\nfrom_b = 2  # step b\n"),
             "c1": (C, "x15 = 15\n", "x15 = 150  # step c\nfrom_c = 3\n")}
    for sid, (_, old, new) in steps.items():
        w = step_copy(r, sid)
        edit(w, "app.py", old, new, sid)
        (w / f"made_by_{sid}.txt").write_text(f"{sid}\n")
        sh("add", "-A", cwd=w); sh("commit", "-qm", f"{sid} file", cwd=w)  # noqa: E702
    t = Tests()
    out: dict[str, dict] = {}

    def go(sid: str) -> None:
        out[sid] = join.put_in(r, BUILD, f"{BUILD}-step-{sid}", steps[sid][0], [s for s, _, _ in steps.values() if s["id"] != sid], run_tests=t)

    ths = [threading.Thread(target=go, args=(sid,)) for sid in steps]
    for th in ths:
        th.start()
    for th in ths:
        th.join(60)
    check(len(out) == 3 and all(o["ok"] and o["how"] == "git" for o in out.values()), "three ending in the same minute are all put in", out)
    check(t.most == 1, "they are taken one after another, never two at once", t.most)
    check(len(t.asked) == 2 and all(a == ["app.py"] for a in t.asked), "the second and third are tested on the file they share", t.asked)
    got = at(r, "app.py")
    lost = [ln for _, _, new in steps.values() for ln in new.splitlines() if ln + "\n" not in got]
    check(not lost, "nothing lost: every line each step added is in the result", lost)
    check(all((r / f"made_by_{sid}.txt").is_file() for sid in steps) and (r / "app.py").read_text() == got and sh("status", "--porcelain", cwd=r) == "",
          "the build's folder holds all three steps' work", sh("status", "--porcelain", cwd=r))
    check(all(sh("merge-base", "--is-ancestor", f"{BUILD}-step-{sid}", BUILD, cwd=r) == "" for sid in steps), "each step's branch is in the build's branch")
    check(copies(r) == 4, "no join worktree is left behind", sh("worktree", "list", cwd=r))

    # over processes too: a lock held by another process makes put_in wait its turn, then give up without changing anything
    r = repo("r4b")
    wa = step_copy(r, "a1")
    edit(wa, "app.py", "x2 = 2\n", "x2 = 3\n", "a")
    lf = join.lock_file(r, BUILD)
    lf.parent.mkdir(parents=True, exist_ok=True)
    holder = subprocess.Popen([sys.executable, "-c", "import fcntl,sys,time\nf=open(sys.argv[1],'w')\nfcntl.flock(f,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(1.2)\n", str(lf)],
                              stdout=subprocess.PIPE, text=True)
    holder.stdout.readline()
    before = tip(r)
    res = join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [], wait_s=0.2)
    check(res["ok"] is False and tip(r) == before, "while another process holds the build's lock nothing is put in", res)
    t0 = time.monotonic()
    res = join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [], wait_s=30)
    check(res["ok"] and time.monotonic() - t0 > 0.3 and tip(r) != before, "it waits its turn and is put in when the other is finished", (res, time.monotonic() - t0))
    holder.wait(10)

    # ── 5. status and notes files never clash ───────────────────────────────────────────────────────────────────────
    r = repo("r5")
    wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
    edit(wa, "_claude/memory/STATUS.md", "- start\n", "- start\n- a landed\n", "a")
    edit(wb, "_claude/memory/STATUS.md", "- start\n", "- start\n- b landed\n", "b")
    join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [])
    res = join.put_in(r, BUILD, f"{BUILD}-step-b1", B, [A], run_fable=lambda ask: 1 / 0)
    got = at(r, "_claude/memory/STATUS.md")
    check(res["ok"] and res["how"] == "git" and res["clashed"] == [] and "- a landed\n" in got and "- b landed\n" in got, "a status file both wrote is settled with both sides' lines, no Fable run", (res, got))

    # ── 6. bring_in: the newest work in a running step's copy, its uncommitted work kept ────────────────────────────
    r = repo("r6")
    wa, wb = step_copy(r, "a1"), step_copy(r, "b1")
    edit(wa, "app.py", "x2 = 2\n", "x2 = 2\nfrom_a = 1  # step a\n", "a")
    edit(wa, "words.txt", "line 5\n", "line 5 by a\n", "a words")
    join.put_in(r, BUILD, f"{BUILD}-step-a1", A, [])
    # b is still running: committed work, uncommitted work in a file a did not change, and a file not added yet
    (wb / "b_done.txt").write_text("b\n")
    sh("add", "-A", cwd=wb); sh("commit", "-qm", "b work", cwd=wb)  # noqa: E702
    (wb / "b_draft.txt").write_text("not added yet\n")
    (wb / "b_done.txt").write_text("b\nstill typing\n")
    res = join.bring_in(wb, BUILD)
    check(res["ok"] and res["clashed"] == [] and sorted(res["changed"]) == ["app.py", "words.txt"], "bring_in: the running step's copy gets the newest work", res)
    check("from_a = 1  # step a\n" in (wb / "app.py").read_text() and sh("merge-base", "--is-ancestor", BUILD, "HEAD", cwd=wb) == "", "the build's branch is in the copy")
    check((wb / "b_done.txt").read_text() == "b\nstill typing\n" and (wb / "b_draft.txt").read_text() == "not added yet\n"
          and sh("status", "--porcelain", cwd=wb).split() == ["M", "b_done.txt", "??", "b_draft.txt"], "its uncommitted work is kept as it was", sh("status", "--porcelain", cwd=wb))
    check(join.bring_in(wb, BUILD)["ok"] and join.bring_in(wb, BUILD)["changed"] == [], "bringing in twice changes nothing")

    # uncommitted work in the very file that comes in, another part of it: set aside, merged, put back
    wc = step_copy(r, "c1")   # made now, so it holds a's work; then the build's branch moves on
    wd = step_copy(r, "d1")
    edit(wd, "app.py", "x29 = 29\n", "x29 = 29\nfrom_d = 4  # step d\n", "d")
    join.put_in(r, BUILD, f"{BUILD}-step-d1", {"id": "d1", "title": "d", "text": "", "files": ["app.py"]}, [A])
    edit(wc, "app.py", "x15 = 15\n", "x15 = 150  # c, not committed\n")
    edit(wc, "words.txt", "line 20\n", "line 20 staged by c\n")
    sh("add", "words.txt", cwd=wc)
    stash_before = sh("stash", "list", cwd=r)
    res = join.bring_in(wc, BUILD)
    text = (wc / "app.py").read_text()
    check(res["ok"] and "from_d = 4  # step d\n" in text and "x15 = 150  # c, not committed\n" in text, "uncommitted work in the same file, another part: merged and put back", (res, text))
    check(sh("status", "--porcelain", cwd=wc).splitlines() == ["M app.py", "M  words.txt"] and "line 20 staged by c\n" in (wc / "words.txt").read_text(),
          "what was staged is still staged, what was not is not", sh("status", "--porcelain", cwd=wc))
    check(sh("stash", "list", cwd=r) == stash_before == "", "the shared stash list is never used", sh("stash", "list", cwd=r))

    # it cannot be done cleanly: the copy is left exactly as it was
    def state(w: Path) -> tuple:
        return (tip(w, "HEAD"), sh("status", "--porcelain", cwd=w), sh("diff", cwd=w), sh("diff", "--cached", cwd=w),
                {p.name: p.read_text() for p in sorted(w.iterdir()) if p.is_file() and p.name != ".git"})

    we = step_copy(r, "e1")
    wf = step_copy(r, "f1")
    edit(wf, "app.py", "x20 = 20\n", "x20 = 2000  # step f\n", "f")
    edit(wf, "words.txt", "line 9\n", "line 9 by f\n", "f words")
    (wf / "new_from_f.txt").write_text("f\n")
    sh("add", "-A", cwd=wf); sh("commit", "-qm", "f new", cwd=wf)  # noqa: E702
    join.put_in(r, BUILD, f"{BUILD}-step-f1", {"id": "f1", "title": "f", "text": "", "files": ["app.py"]}, [A])
    edit(we, "app.py", "x20 = 20\n", "x20 = 21  # e, not committed\n")
    edit(we, "words.txt", "line 25\n", "line 25 staged by e\n")
    sh("add", "words.txt", cwd=we)
    was = state(we)
    res = join.bring_in(we, BUILD)
    check(res["ok"] is False and res["clashed"] == ["app.py"] and "tried again at the step's end" in res["note"], "the same line, not committed: bring_in says it could not", res)
    check(state(we) == was, "…and the copy is exactly as it was (head, staged, not staged, files)", (state(we)[1], was[1]))

    wg = step_copy(r, "g1")
    sh("reset", "-q", "--hard", "main", cwd=wg)   # an old copy, from before f was put in
    edit(wg, "app.py", "x20 = 20\n", "x20 = 22  # g, committed\n", "g")
    (wg / "g_draft.txt").write_text("draft\n")
    edit(wg, "words.txt", "line 1\n", "line 1 by g, not committed\n")
    was = state(wg)
    res = join.bring_in(wg, BUILD)
    check(res["ok"] is False and res["clashed"] == ["app.py"], "the step's committed work clashes: bring_in says which file", res)
    check(state(wg) == was, "…and the copy is exactly as it was")

    wh = step_copy(r, "h1")
    sh("reset", "-q", "--hard", "main", cwd=wh)
    (wh / "new_from_f.txt").write_text("h made a file of the same name, not added yet\n")
    was = state(wh)
    res = join.bring_in(wh, BUILD)
    check(res["ok"] is False and res["clashed"] == ["new_from_f.txt"] and state(wh) == was, "a file the step has not added yet is never written over", res)
    check(join.bring_in(wh, "no-such-branch")["ok"] is False and state(wh) == was, "a branch that is not there: nothing happens")
    # …and what bring_in could not do is done at the step's end, by put_in
    sh("add", "-A", cwd=we); sh("commit", "-qm", "e", cwd=we)  # noqa: E702
    res = join.put_in(r, BUILD, f"{BUILD}-step-e1", {"id": "e1", "title": "e", "text": "", "files": ["app.py"]}, [A],
                      run_fable=lambda ask: ask["ours"].replace("x20 = 2000  # step f", "x20 = 2021  # step f and e"))
    check(res["ok"] and res["how"] == "fable" and "x20 = 2021  # step f and e\n" in at(r, "app.py") and "line 25 staged by e\n" in at(r, "words.txt"),
          "what bring_in left is joined at the step's end", res)

    # ── 7. who touches whom ─────────────────────────────────────────────────────────────────────────────────────────
    s = lambda i, *fs: {"id": i, "files": list(fs)}  # noqa: E731
    check(join.touches(s("a", "x/a.py", "x/b.py"), s("b", "x/b.py")), "touches: a file both list")
    check(not join.touches(s("a", "x/a.py"), s("b", "x/b.py", "y/a.py")), "touches: different files do not meet")
    check(join.touches(s("a", "x/"), s("b", "x/deep/b.py")) and join.touches(s("a", "x/deep/b.py"), s("b", "x")), "touches: a folder and a file in it")
    check(not join.touches(s("a", "x/"), s("b", "xy/b.py")), "touches: a folder is not a prefix of another name")
    check(join.touches(s("a", "x/*.py"), s("b", "x/b.py")) and not join.touches(s("a", "x/*.ts"), s("b", "x/b.py")), "touches: a pattern")
    check(join.touches(s("a", "./x/a.py"), s("b", "x/a.py")), "touches: ./ in front makes no difference")
    check(join.touches(s("a"), s("b", "x/b.py")), "touches: a step with no list may change anything")
    check(not join.touches(s("a", "x/a.py"), s("a", "x/a.py")), "touches: a step does not touch itself")
    check(join.touches(["x/a.py"], ["x/a.py"]) and not join.touches(["x/a.py"], ["x/b.py"]), "touches: plain file lists")
    running = [s("b", "x/b.py"), s("c", "y/c.py"), s("d", "x/a.py", "z.py"), s("a", "x/a.py")]
    check([x["id"] for x in join.who_to_refresh(s("a", "x/a.py", "x/b.py"), running)] == ["b", "d"], "who_to_refresh: the running steps a finished step touches",
          [x["id"] for x in join.who_to_refresh(s("a", "x/a.py", "x/b.py"), running)])
    check(join.who_to_refresh(s("a", "q.py"), running) == [] and join.who_to_refresh(s("a", "q.py"), None) == [], "who_to_refresh: nobody when nothing meets")
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_join.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
