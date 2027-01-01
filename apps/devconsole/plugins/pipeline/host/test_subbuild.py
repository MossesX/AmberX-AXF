"""A step that fails once moves to a sub build (host/subbuild.py), on a scratch git repo.

    python3 apps/devconsole/plugins/pipeline/host/test_subbuild.py

No console, no GitHub, no model, no run: the build's worktree, the steps' own worktrees and their branches are made
the way host/together.py makes them, and the move is called on them. Fails when:
- a failed step with nothing behind it does not leave alone, or takes a step that does not need it
- a failed step with two steps behind it (one through the other) does not take both, with their full text
- a step that everything needs, or the only step, is moved out (there is nothing to land: it keeps its tries)
- a build with `parentId` moves a step out (a sub build of a sub build)
- the move record is not exactly {subId, steps, failedStep, why, branch, texts, tries: [{n, did, stopped, next}]}
- half-done work is still in the build's branch after the move, or is not on the kept branch (a step in a worktree
  of its own, a step in the build's own worktree, a finished step that was brought in)
- the second look does not move a finished step whose tests are red into the same record, or leaves its work in
  the build; or a take-out that does not go cleanly leaves the build's branch changed
- Brett is told more than once, or the message does not say what goes on, what moved and why it failed
- a move stopped at any point in the middle is left half: the next call must finish it (or undo it), and doing
  it twice must change nothing

The pieces the wiring is made of (host/jam.py, host/runner.py; the wiring itself, through the pipeline's own passes,
is host/test_subbuild_move.py). Fails when:
- the runner plan waits for a step that left, starts it, counts it as blocking or lets it hold a step back (both
  rules), or does not call the build all done when every step that stayed is finished
- the host's own record of a move (a ref in the repo) is not read back whole, in order, after a "restart", or a
  second look's fuller record does not replace the first
- a sub build's failed step is not found (by its id; by what a step designed again covers), does not start on its
  next try, or a step that did not fail starts anywhere but on its first; every try used does not end the sub build
- the tries a step used before it came to a sub build are not written where the next brief and the record read them
- a sub build's worktree is not made off main with the unfinished work merged in, or a finished step that was taken
  out of the build it came from is not put back (also when the sub build's steps were designed again)
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

TMP = Path(tempfile.mkdtemp(prefix="pv-subbuild-"))
ORIGIN, SCR, PV1 = TMP / "origin.git", TMP / "scratch", TMP / "pv1"
sh = lambda *xs, cwd=None: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
sh("init", "-q", "--bare", "-b", "main", str(ORIGIN))
sh("clone", "-q", str(ORIGIN), str(SCR))
(SCR / "base.py").write_text("base\n")
(SCR / "shared.py").write_text("one\ntwo\nthree\n")
sh("add", "-A", cwd=SCR); sh("commit", "-qm", "base", cwd=SCR); sh("push", "-q", "origin", "HEAD:main", cwd=SCR)  # noqa: E702
os.environ.update(
    AXF_PIPELINE_V1_DIR=str(PV1), AXF_PIPELINE_REPO=str(SCR), AXF_PIPELINE_SPLITTER="off", AXF_PIPELINE_WORKERS="off", AXF_RULES_URL="off",
    GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")

from host import jam, launcher, notes, runner, subbuild, together  # noqa: E402

fails = passed = 0


def check(ok, name: str, detail="") -> None:
    global fails, passed
    if ok:
        passed += 1
        return
    fails += 1
    print(f"  ✗ {name}" + (f"\n      {str(detail)[:900]}" if detail != "" else ""))


def step(sid: str, after: list[str] | None = None, status: str = "todo", title: str = "") -> dict:
    return {"id": sid, "title": title or f"Part {sid}", "text": f"Do part {sid}, all of it.\nSecond line of {sid}.", "brief": f"brief of {sid}",
            "after": after or [], "status": status, "files": [f"{sid}.py"]}


def build(bid: str, steps: list[dict], **kw) -> dict:
    """A build record and its worktree on its own branch, off main, as the launcher makes it."""
    wt = together.build_dir(bid)
    wt.parent.mkdir(parents=True, exist_ok=True)
    sh("worktree", "add", "-q", "-b", f"claude/pv1-{bid}", str(wt), "origin/main", cwd=SCR)
    return {"id": bid, "title": f"Build {bid}", "status": "building", "noRounds": True, "steps": steps, **kw}


def start(b: dict, sid: str) -> Path:
    """A step starts in a worktree of its own (host/together.py), its start commit marked."""
    swt = together.make(b["id"], sid)
    sh("update-ref", launcher.start_ref(sid), together._head(swt), cwd=SCR)
    next(s for s in b["steps"] if s["id"] == sid)["status"] = "running"
    return swt


def finish(b: dict, sid: str, files: dict[str, str]) -> None:
    """A step's run ends well: its work is brought into the build's branch and its worktree goes."""
    swt = together.step_dir(b["id"], sid)
    if not swt.is_dir():
        swt = start(b, sid)
    for f, body in files.items():
        (swt / f).write_text(body)
    got = together.bring(b, sid)
    assert got["state"] == "in", got
    together.drop(b["id"], sid)
    next(s for s in b["steps"] if s["id"] == sid)["status"] = "done"


def half(b: dict, sid: str, files: dict[str, str], commit: bool = False) -> Path:
    """A step's run fails and leaves half-done work in its own worktree (committed or not)."""
    swt = together.step_dir(b["id"], sid)
    if not swt.is_dir():
        swt = start(b, sid)
    for f, body in files.items():
        (swt / f).write_text(body)
    if commit:
        sh("add", "-A", cwd=swt); sh("commit", "-qm", "wip", cwd=swt)  # noqa: E702
    next(s for s in b["steps"] if s["id"] == sid)["status"] = "running"
    return swt


def files_at(rev: str, wt: Path = SCR) -> set[str]:
    return set(sh("ls-tree", "-r", "--name-only", rev, cwd=wt).splitlines())


def head(bid: str) -> str:
    return together._head(together.build_dir(bid))


def has_ref(ref: str) -> bool:
    return subprocess.run(["git", "-C", str(SCR), "rev-parse", "-q", "--verify", ref], capture_output=True).returncode == 0


class Stop(Exception):
    pass


def stop_at(point: str, fn):
    """Run `fn` and stop it (as a restart would) the first time the move passes `point`. → whether it was reached."""
    def hook(name: str) -> None:
        if name == point:
            subbuild.HOOK = None
            raise Stop(name)
    subbuild.HOOK = hook
    try:
        fn()
        return False
    except Stop:
        return True
    finally:
        subbuild.HOOK = None


NO_RUNS = lambda names: []  # noqa: E731
KEYS = ["subId", "steps", "failedStep", "why", "branch", "texts", "tries"]

try:
    # ── who leaves (no git) ─────────────────────────────────────────────────────────────────────────────────────────
    S = [step("a"), step("b"), step("c", ["b"]), step("d", ["c"]), step("e")]
    check(subbuild.leavers(S, "a") == ["a"], "a failed step with nothing behind it leaves alone", subbuild.leavers(S, "a"))
    check(subbuild.leavers(S, "b") == ["b", "c", "d"], "a failed step takes the step that needs it and the one that needs that one", subbuild.leavers(S, "b"))
    check(subbuild.leavers(S, "zz") == [], "a step that is not in the build moves nothing")
    d = subbuild.decide({"id": "x", "steps": S}, "b")
    check(d["move"] and d["steps"] == ["b", "c", "d"] and d["left"] == ["a", "e"], "decide: who leaves and who stays", d)
    allneed = [step("a"), step("b", ["a"]), step("c", ["b"])]
    d = subbuild.decide({"id": "x", "steps": allneed}, "a")
    check(not d["move"] and "nothing to land" in d["why"] and "every step that is left needs it" in d["why"], "everything left needs it: no move", d)
    d = subbuild.decide({"id": "x", "steps": [step("a")]}, "a")
    check(not d["move"] and "only step" in d["why"], "the only step: no move", d)
    d = subbuild.decide({"id": "x", "steps": [step("a"), step("b", status="skipped")]}, "a")
    check(not d["move"], "a skipped step is nothing to land: no move", d)
    d = subbuild.decide({"id": "x", "parentId": "p-1", "steps": S}, "a")
    check(not d["move"] and "sub build of a sub build" in d["why"], "a build with parentId never moves a step out", d)
    prove = [step("a"), step("b"), step("p", title="Prove it: try the list")]
    check(subbuild.leavers(prove, "a") == ["a", "p"], "a Prove it step needs every step before it", subbuild.leavers(prove, "a"))
    d = subbuild.decide({"id": "x", "steps": S, "moved": [{"subId": "sub1-x", "steps": ["b", "c", "d"]}]}, "e")
    check(d["move"] and d["left"] == ["a"], "steps moved out before are not counted as left", d)
    d = subbuild.decide({"id": "x", "steps": S, "moved": [{"subId": "sub1-x", "steps": ["a", "e"]}]}, "b")
    check(not d["move"], "after an earlier move, a step that everything left needs does not move", d)
    check(subbuild.sub_id({"id": "p-1"}) == "sub1-p-1" and subbuild.sub_id({"id": "p-1", "moved": [{}]}) == "sub2-p-1", "the sub build's id never starts with the build's id")
    t = subbuild.tries("it crashed", "t1")
    check(t == [{"n": 1, "did": "the step's first run", "stopped": "it crashed", "next": "try 2 of 3 on fable, in the sub build"}], "one failed try is written down, and the next is the second", t)
    rec = {"tries": t, "why": "it crashed"}
    check(subbuild.next_stage(rec) == "t2", "the sub build carries the later tries: the next one is try 2")
    for _ in range(len(jam.STAGES)):
        rec = subbuild.add_try(rec, "still red")
    check(len(rec["tries"]) == len(jam.STAGES) and subbuild.next_stage(rec) is None and rec["tries"][-1]["next"] == "", "after the last try there is no next one", rec["tries"][-1])
    check("failed after 5 tries" in subbuild.last_word(rec) and "still red" in subbuild.last_word(rec), "the sub build says why it failed after the last try", subbuild.last_word(rec))

    # ── a failed step with nothing behind it; half-done work must not land ──────────────────────────────────────────
    B = build("b1", [step("a1"), step("f1"), step("c1")])
    finish(B, "a1", {"a1.py": "a\n"})
    swt = half(B, "f1", {"f1.py": "half\n", "base.py": "base\nbroken by f1\n"})
    sh("update-ref", jam.ref("f1", "t2"), together._head(swt), cwd=SCR)   # a marker the old ladder would have left
    (swt / notes.note_file("b1", "f1")).parent.mkdir(parents=True, exist_ok=True)
    (swt / notes.note_file("b1", "f1")).write_text("## _claude/memory/STATUS.md\nf1 is done (it is not)\n")
    before = head("b1")
    told: list[tuple[str, str]] = []
    saved: list = []
    tell = lambda text, key: told.append((text, key))  # noqa: E731
    stopped: list[str] = []
    got = subbuild.move(B, "f1", "the run ended with exit 1 (crash)", save=saved.append, tell=tell, stop=stopped.extend)
    r = got.get("record") or {}
    check("pv1-b1-f1" in stopped and "pv1-b1-f1-t2" in stopped and all(x.startswith("pv1-b1-f1") for x in stopped), "the runs of the step that leaves are stopped, and no other", stopped[:6])
    check(subbuild.resume(build("b0", [step("a0")])) is None, "a build with no move begun has nothing to resume")
    check(got["state"] == "moved" and list(r) == KEYS, "the move record has exactly the agreed names, in order", got)
    check(r.get("steps") == ["f1"] and r.get("failedStep") == "f1" and got["left"] == ["a1", "c1"], "only the failed step left; the rest goes on", got)
    check(r.get("subId") == "sub1-b1" and r.get("branch") == "claude/pv1-sub1-b1-kept" and r.get("why") == "the run ended with exit 1 (crash)", "sub id, branch and why", r)
    check(r.get("texts") == {"f1": "Do part f1, all of it.\nSecond line of f1."}, "the step's full text is kept", r.get("texts"))
    check([list(x) for x in r.get("tries") or []] == [["n", "did", "stopped", "next"]] and r["tries"][0]["stopped"] == r["why"], "the first try is written down", r.get("tries"))
    kept = files_at(r["branch"])
    check("f1.py" in kept and sh("show", f"{r['branch']}:base.py", cwd=SCR) == "base\nbroken by f1", "the unfinished work is on its own branch", kept)
    check(head("b1") == before and "f1.py" not in files_at("claude/pv1-b1") and sh("show", "claude/pv1-b1:base.py", cwd=SCR) == "base",
          "nothing half done is in the build's branch", files_at("claude/pv1-b1"))
    check("a1.py" in files_at("claude/pv1-b1"), "the finished step's work is still in the build")
    check(not together.step_dir("b1", "f1").exists() and not has_ref(f"refs/heads/{together.step_branch('b1', 'f1')}"), "the step's own worktree and branch are gone")
    check(not has_ref(launcher.start_ref("f1")) and not has_ref(jam.ref("f1", "t2")), "its run markers are gone (the sub build's runs are never read as these)")
    check(not (together.build_dir("b1") / notes.note_file("b1", "f1")).exists() and (PV1 / "moved-notes" / "sub1-b1" / "f1.md").is_file(),
          "its status lines are set aside, not folded into the build")
    check(len(told) == 1 and told[0][1] == "sub1-b1", "Brett is told once", told)
    msg = told[0][0] if told else ""
    check("Goes on: 2 steps (Part a1; Part c1)" in msg and "Moved to a sub build (sub1-b1): Part f1, which failed" in msg
          and "Why it failed: the run ended with exit 1 (crash)" in msg and "waits for your word" in msg and r["branch"] in msg,
          "the message says what goes on, what moved and why it failed", msg)
    check(saved and saved[-1]["phase"] == "done" and saved[0]["phase"] == "start" and subbuild.pending(B)["phase"] == "done", "the journal was written down as the move went", [x and x["phase"] for x in saved])
    again = subbuild.move(B, "f1", "the run ended with exit 1 (crash)", save=saved.append, tell=tell, stop=NO_RUNS)
    check(again["state"] == "moved" and again["record"] == r and len(told) == 1 and head("b1") == before, "asked twice before the record is stored: the same answer, nothing said or done again", again)
    B["moved"] = subbuild.with_record(B, r)
    check(subbuild.with_record(B, r) == [r], "writing the record twice keeps one")
    check(subbuild.close(B, saved.append) and subbuild.pending(B) is None and saved[-1] is None and not has_ref(subbuild.journal_ref("b1")), "the journal is closed once the record is stored")
    again = subbuild.move(B, "f1", "x", tell=tell, stop=NO_RUNS)
    check(again["state"] == "already" and again["record"] == r and len(told) == 1, "a step that moved out before is not moved again", again)
    check(subbuild.drop_kept(r) and not has_ref(f"refs/heads/{r['branch']}"), "the kept branch goes once the sub build has landed")

    # ── a failed step with two steps behind it ──────────────────────────────────────────────────────────────────────
    B = build("b2", [step("g2"), step("f2"), step("d2", ["f2"]), step("e2", ["d2"])])
    start(B, "g2")   # still running beside it: it is left alone
    half(B, "f2", {"f2.py": "half\n"}, commit=True)
    told.clear()
    got = subbuild.move(B, "f2", "its tests failed", tell=tell, stop=NO_RUNS)
    r = got.get("record") or {}
    check(got["state"] == "moved" and r.get("steps") == ["f2", "d2", "e2"] and got["left"] == ["g2"], "the failed step and both steps behind it left", got)
    check(set(r.get("texts") or {}) == {"f2", "d2", "e2"} and r["texts"]["e2"].startswith("Do part e2"), "every step that left has its full text", r.get("texts"))
    check("f2.py" in files_at(r["branch"]) and "f2.py" not in files_at("claude/pv1-b2"), "committed half-done work is kept and not in the build")
    check(together.step_dir("b2", "g2").is_dir() and has_ref(launcher.start_ref("g2")), "a step that does not need it is left running")
    check("and 2 steps that need it (Part d2; Part e2)" in told[0][0] and "Goes on: 1 step (Part g2)" in told[0][0], "the message names the steps that went with it", told[0][0])

    # ── a step that everything needs; the only step; a sub build ────────────────────────────────────────────────────
    B = build("b3", [step("f3"), step("d3", ["f3"]), step("e3", ["d3"])])
    swt = half(B, "f3", {"f3.py": "half\n"})
    told.clear()
    got = subbuild.move(B, "f3", "it crashed", tell=tell, stop=NO_RUNS)
    check(got["state"] == "none" and "nothing to land" in got["why"] and got["steps"] == ["f3", "d3", "e3"], "a step that everything needs does not move", got)
    check(swt.is_dir() and (swt / "f3.py").is_file() and has_ref(launcher.start_ref("f3")) and subbuild.pending(B) is None
          and not has_ref("refs/heads/claude/pv1-sub1-b3-kept") and told == [], "and nothing was changed or said: it keeps its tries where it is")
    B = build("b4", [step("a4"), step("f4"), step("c4")], parentId="p-parent")
    finish(B, "a4", {"a4.py": "a\n"})
    swt = half(B, "f4", {"f4.py": "half\n"})
    got = subbuild.move(B, "f4", "it crashed", tell=tell, stop=NO_RUNS)
    check(got["state"] == "none" and "sub build of a sub build" in got["why"] and swt.is_dir() and subbuild.pending(B) is None and told == [],
          "a build with parentId makes no sub build of a sub build", got)

    # ── half-done work in the build's own worktree (a step that ran alone) ──────────────────────────────────────────
    B = build("b5", [step("a5"), step("f5"), step("c5")])
    B.pop("noRounds")
    bwt = together.build_dir("b5")
    (bwt / "a5.py").write_text("a\n")
    together.checkpoint(bwt, "Step: a5")
    B["steps"][0]["status"] = "done"
    since = head("b5")
    sh("update-ref", launcher.start_ref("f5"), since, cwd=SCR)
    B["steps"][1]["status"] = "running"
    (bwt / "f5.py").write_text("half\n")
    sh("add", "-A", cwd=bwt); sh("commit", "-qm", "wip by the run", cwd=bwt)  # noqa: E702
    (bwt / "a5.py").write_text("a\nbroken by f5\n")
    (bwt / "f5b.py").write_text("untracked half\n")
    got = subbuild.move(B, "f5", "it hung", stop=NO_RUNS)
    r = got.get("record") or {}
    check(got["state"] == "moved" and head("b5") == since and sh("status", "--porcelain", cwd=bwt) == "", "the build's worktree is back on the commit the step started from", got)
    check(not (bwt / "f5.py").exists() and not (bwt / "f5b.py").exists() and (bwt / "a5.py").read_text() == "a\n", "nothing half done is left in the build's worktree")
    check({"f5.py", "f5b.py"} <= files_at(r["branch"]) and sh("show", f"{r['branch']}:a5.py", cwd=SCR) == "a\nbroken by f5", "all of it is on the kept branch")
    B = build("b6", [step("a6"), step("f6"), step("c6")])
    B.pop("noRounds")
    bwt = together.build_dir("b6")
    sh("update-ref", launcher.start_ref("f6"), head("b6"), cwd=SCR)
    (bwt / "f6.py").write_text("half\n")
    B["steps"][1]["status"] = "running"
    together.checkpoint(bwt, "wip")
    sh("update-ref", launcher.start_ref("c6"), head("b6"), cwd=SCR)   # another step started on top of the half-done work
    before = head("b6")
    got = subbuild.move(B, "f6", "it crashed", stop=NO_RUNS)
    check(got["state"] == "none" and "can't be told apart" in got["why"] and head("b6") == before and subbuild.pending(B) is None
          and not has_ref("refs/heads/claude/pv1-sub1-b6-kept"), "work that can't be told apart is not moved, and the move is undone whole", got)

    # ── the second look ─────────────────────────────────────────────────────────────────────────────────────────────
    B = build("b7", [step("a7"), step("f7"), step("c7"), step("d7", ["c7"]), step("e7")])
    finish(B, "a7", {"a7.py": "a\n"})
    finish(B, "c7", {"c7.py": "uses f7\n"})
    half(B, "f7", {"f7.py": "half\n"})
    told.clear()
    got = subbuild.move(B, "f7", "it crashed", tell=tell, stop=NO_RUNS)
    r = got["record"]
    B["moved"] = subbuild.with_record(B, r)
    check(got["left"] == ["a7", "c7", "d7", "e7"] and "c7.py" in files_at("claude/pv1-b7"), "before the second look the finished step is still in the build")
    look = subbuild.second_look(B, r, ["c7"], stop=NO_RUNS)
    r2 = look.get("record") or {}
    check(look["state"] == "moved" and look.get("added") == ["c7", "d7"] and r2.get("steps") == ["f7", "c7", "d7"] and look["left"] == ["a7", "e7"],
          "a finished step whose tests are red moves too, with what needs it, into the same record", look)
    check(list(r2) == KEYS and r2["subId"] == r["subId"] and r2["branch"] == r["branch"] and set(r2["texts"]) == {"f7", "c7", "d7"}, "the same move record, with their texts", r2)
    check("c7.py" not in files_at("claude/pv1-b7") and "a7.py" in files_at("claude/pv1-b7") and sh("status", "--porcelain", cwd=together.build_dir("b7")) == "",
          "its work is taken out of the build; the other finished step's stays", files_at("claude/pv1-b7"))
    check({"f7.py", "c7.py"} <= files_at(r2["branch"]), "its work is added to the kept branch, beside the unfinished work", files_at(r2["branch"]))
    check(not has_ref(together.in_ref("c7")) and len(told) == 1, "its markers are gone, and Brett is not told a second time by the look")
    B["moved"] = subbuild.with_record(B, r2)
    check(len(B["moved"]) == 1 and B["moved"][0]["steps"] == ["f7", "c7", "d7"], "the build's moved list holds one record for the sub build")
    h = head("b7")
    same = subbuild.second_look(B, r2, ["c7"], stop=NO_RUNS)
    check(same["state"] == "same" and head("b7") == h, "the second look asked twice changes nothing", same)
    subbuild.close(B)

    B = build("b8", [step("a8"), step("f8"), step("c8"), step("d8")])
    finish(B, "c8", {"shared.py": "one\ntwo by c8\nthree\n"})
    finish(B, "d8", {"shared.py": "one\ntwo by c8 and d8\nthree\n"})   # a step that stays changed the same line after it
    half(B, "f8", {"f8.py": "half\n"})
    got = subbuild.move(B, "f8", "it crashed", stop=NO_RUNS)
    r = got["record"]
    B["moved"] = subbuild.with_record(B, r)
    subbuild.close(B)
    h, tip = head("b8"), sh("rev-parse", r["branch"], cwd=SCR)
    look = subbuild.second_look(B, r, ["c8"], stop=NO_RUNS)
    check(look["state"] == "none" and "can't be taken out of the build cleanly" in look["why"] and look["record"]["steps"] == ["f8"], "a take-out that does not go cleanly is refused, with the reason", look)
    check(head("b8") == h and sh("status", "--porcelain", cwd=together.build_dir("b8")) == "" and sh("rev-parse", r["branch"], cwd=SCR) == tip
          and has_ref(together.in_ref("c8")), "and the build's branch and the kept branch are exactly what they were")
    check((subbuild.pending(B) or {}).get("phase") == "done" and subbuild.record_of(subbuild.pending(B)) == r, "the journal is back on the finished first move")

    # ── a stop or restart in the middle of the move ─────────────────────────────────────────────────────────────────
    POINTS = ["journal:start", "journal:kept", "out:f{n}", "journal:out", "journal:done"]
    for i, point in enumerate(POINTS):
        n = f"9{i}"
        B = build(f"b{n}", [step(f"a{n}"), step(f"f{n}"), step(f"d{n}", [f"f{n}"]), step(f"c{n}")])
        finish(B, f"a{n}", {f"a{n}.py": "a\n"})
        half(B, f"f{n}", {f"f{n}.py": "half\n"})
        told.clear()
        point = point.format(n=n)
        go = lambda: subbuild.move(B, f"f{n}", "it crashed", tell=tell, stop=NO_RUNS)  # noqa: E731, B023
        hit = stop_at(point, go)
        check(hit and subbuild.pending(B) is not None, f"stopped at {point}: the journal says a move was begun", hit)
        got = subbuild.resume(B, tell=tell, stop=NO_RUNS) if i % 2 else go()
        r = got.get("record") or {}
        ok = (got["state"] == "moved" and r.get("steps") == [f"f{n}", f"d{n}"] and f"f{n}.py" in files_at(r["branch"])
              and f"f{n}.py" not in files_at(f"claude/pv1-b{n}") and f"a{n}.py" in files_at(f"claude/pv1-b{n}")
              and not together.step_dir(f"b{n}", f"f{n}").exists() and not has_ref(launcher.start_ref(f"f{n}")))
        check(ok, f"stopped at {point}: the next call finishes the move whole", got)
        check(len(told) == 1, f"stopped at {point}: Brett is told once", len(told))
        tip = sh("rev-parse", r["branch"], cwd=SCR)
        again = go()
        check(again.get("record") == r and sh("rev-parse", r["branch"], cwd=SCR) == tip and len(told) == 1, f"stopped at {point}: doing it again changes nothing", again)

    # stopped in the middle of the second look's take-out (between the revert and its commit, and after it)
    for i, point in enumerate(["reverting:c{n}", "journal:kept", "out:c{n}", "journal:out"]):
        n = f"8{i}"
        B = build(f"b{n}", [step(f"a{n}"), step(f"f{n}"), step(f"c{n}")])
        finish(B, f"a{n}", {f"a{n}.py": "a\n"})
        finish(B, f"c{n}", {f"c{n}.py": "uses f\n"})
        half(B, f"f{n}", {f"f{n}.py": "half\n"})
        r = subbuild.move(B, f"f{n}", "it crashed", stop=NO_RUNS)["record"]
        B["moved"] = subbuild.with_record(B, r)
        if i % 2:
            subbuild.close(B)
        point = point.format(n=n)
        look = lambda: subbuild.second_look(B, r, [f"c{n}"], stop=NO_RUNS)  # noqa: E731, B023
        hit = stop_at(point, look)
        got = subbuild.resume(B, stop=NO_RUNS) if i % 2 else look()
        r2 = got.get("record") or {}
        bwt = together.build_dir(f"b{n}")
        ok = (hit and got["state"] == "moved" and r2.get("steps") == [f"f{n}", f"c{n}"] and f"c{n}.py" not in files_at(f"claude/pv1-b{n}")
              and f"a{n}.py" in files_at(f"claude/pv1-b{n}") and {f"f{n}.py", f"c{n}.py"} <= files_at(r2["branch"])
              and sh("status", "--porcelain", cwd=bwt) == "" and not (bwt / f"c{n}.py").exists())
        check(ok, f"second look stopped at {point}: the next call finishes it whole", got)
        outs = [ln for ln in sh("log", "--format=%B", f"claude/pv1-b{n}", cwd=SCR).splitlines() if ln == f"pv1-out: c{n}"]
        check(len(outs) == 1, f"second look stopped at {point}: the step is taken out once, not twice", outs)

    # ── the pieces the wiring is made of (host/runner.py, host/jam.py) ─────────────────────────────────────────────
    P = [step("ra", status="done"), step("rf", status="failed"), step("rc", after=["rf"]), step("rd")]
    moved_rec = {"subId": "sub1-br", "steps": ["rf", "rc"], "failedStep": "rf", "why": "boom", "branch": "claude/pv1-sub1-br-kept", "texts": {}, "tries": []}
    groups = [["ra"], ["rf"], ["rc"], ["rd"]]
    blocked = runner.plan_steps(groups, P, {"noRounds": True})
    gone = runner.plan_steps(groups, P, {"noRounds": True, "moved": [moved_rec]})
    check(blocked["state"] == "blocked" and gone["state"] == "run" and gone["run"] == ["rd"] and gone["moved"] == ["rf", "rc"] and not gone["failed"],
          "runner plan, no rounds: a step that left is not blocking, not started and not waited for; the rest runs", [blocked, gone])
    in_rounds = runner.plan_steps(groups, P, {"moved": [moved_rec]})
    by_mark = runner.plan_steps(groups, [{**x, **({"movedTo": "sub1-br"} if x["id"] in ("rf", "rc") else {})} for x in P], {"noRounds": True})
    check(in_rounds["state"] == "run" and in_rounds["run"] == ["rd"] and in_rounds["moved"] == ["rf", "rc"] and by_mark["run"] == ["rd"] and by_mark["moved"] == ["rf", "rc"],
          "runner plan: the same in rounds, and for steps Build Studio marked movedTo (no record needed)", [in_rounds, by_mark])
    done_ = runner.plan_steps(groups, [{**x, "status": "done"} if x["id"] == "rd" else x for x in P], {"noRounds": True, "moved": [moved_rec]})
    check(done_["state"] == "all-done" and "moved" in done_ and "moved" not in runner.plan_steps(groups, [step("ra")], {"noRounds": True}) | {"x": 1},
          "runner plan: the build is all done when every step that stayed is finished; it never waits for the sub build", done_)

    check(jam.moves("br") == [] and jam.with_moves({"id": "br", "steps": P}) == {"id": "br", "steps": P}, "no move written down: the build is read as it is")
    jam.keep_move("br", {**moved_rec, "subId": "sub2-br", "steps": ["rd"], "failedStep": "rd"})
    jam.keep_move("br", moved_rec)
    jam.keep_move("br", {**moved_rec, "steps": ["rf", "rc", "ra"]})   # the second look's fuller record
    got = jam.moves("br")
    check([m["subId"] for m in got] == ["sub1-br", "sub2-br"] and got[0]["steps"] == ["rf", "rc", "ra"] and list(got[0]) == list(moved_rec),
          "the host's own record of a move is read back whole from the repo, in the order the moves were made; a fuller one replaces the first", got)
    wm = jam.with_moves({"id": "br", "steps": [{**x, **({"movedTo": "sub9-br"} if x["id"] == "ra" else {})} for x in P], "moved": [{**moved_rec, "steps": ["rf"]}]})
    check({m["subId"]: m["steps"] for m in wm["moved"]} == {"sub1-br": ["rf", "rc", "ra"], "sub2-br": ["rd"]},
          "the build's moved list as the host knows it: its own records win over an older one on the build", wm["moved"])
    only_marks = jam.with_moves({"id": "bq", "steps": [{**x, **({"movedTo": "sub1-bq"} if x["id"] == "rf" else {})} for x in P]})
    check(only_marks["moved"] == [{"subId": "sub1-bq", "steps": ["rf"]}], "with no record left on the host, the steps Build Studio marked movedTo say who left", only_marks.get("moved"))
    gone_refs = jam.clear_build({"id": "br", "steps": []})
    check(jam.moves("br") == [] and len([r for r in gone_refs if r.startswith("refs/pv1-moved/br/")]) == 2, "a build that landed or was stopped takes its move records with it", gone_refs)

    one_try = [{"n": 1, "did": "wrote the grid", "stopped": "the type check is red", "next": "try 2 of 3 on fable, in the sub build"}]
    SUBB = {"id": "sub1-bs", "parentId": "bs", "origin": {"failedStep": "sf", "why": "the type check is red", "branch": "claude/pv1-sub1-bs-kept", "tries": one_try},
            "steps": [step("sf", title="The grid"), step("sc", after=["sf"])]}
    check(jam.failed_here(SUBB) == "sf" and jam.sub_stage(SUBB, "sf") == "t2" and jam.sub_stage(SUBB, "sc") == "t1",
          "a sub build's failed step starts on try 2; a step that did not fail starts on its first", [jam.failed_here(SUBB), jam.sub_stage(SUBB, "sf")])
    DES = {**SUBB, "steps": [{**step("g1"), "covers": ["sf"]}, {**step("g2"), "covers": ["sf"]}, {**step("g3", after=["g1"]), "covers": ["sc"]}], "planSteps": SUBB["steps"]}
    check(jam.failed_here(DES) == "g1" and [jam.sub_stage(DES, x) for x in ("g1", "g2", "g3")] == ["t2", "t1", "t1"],
          "its steps designed again at its split (ids of their own): the first step made from the failed one carries the later tries", [jam.failed_here(DES)])
    check(jam.failed_here({**SUBB, "steps": [step("zz"), step("zy")]}) == "zz" and jam.failed_here({"id": "x", "steps": [step("sf")]}) == ""
          and jam.sub_stage({"id": "x", "steps": [step("sf")]}, "sf") == "t1" and jam.sub_stage({"id": "x", "parentId": "y", "steps": [step("sf")]}, "sf") == "t1",
          "a failed step no step names or covers: the sub build's first step carries it; a build that is no sub build starts every step on its first try")
    used = [{"n": n, "did": "d", "stopped": "s", "next": ""} for n in range(1, len(jam.STAGES) + 1)]
    check(jam.sub_stage({**SUBB, "origin": {**SUBB["origin"], "tries": used}}, "sf") is None
          and [jam.sub_stage({**SUBB, "origin": {**SUBB["origin"], "tries": used[:n]}}, "sf") for n in (2, 3, 4)] == ["t3", "fix", "t4"],
          "each try used before moves its next run one stage on; with every try used there is none left (the sub build fails)")
    brief_ = jam.with_origin(SUBB, "Do the grid.")
    check("This build is a sub build: step 'The grid' failed once" in brief_ and "the type check is red" in brief_ and "claude/pv1-sub1-bs-kept" in brief_
          and jam.with_origin(SUBB, brief_) == brief_ and jam.with_origin({"id": "x"}, "Do the grid.") == "Do the grid.",
          "a sub build's brief says where it came from and where the unfinished work is, once; any other brief is left as it is", brief_)
    seeded = jam.seed_tries(SCR, "pv1-sub1-bs-sf", one_try)
    back = jam.try_records(SCR, "pv1-sub1-bs-sf", "t1")
    check(seeded == 1 and jam.seed_tries(SCR, "pv1-sub1-bs-sf", one_try) == 0 and len(back) == 1 and list(back[0]) == ["n", "did", "stopped", "next"]
          and back[0]["did"] == "wrote the grid" and back[0]["stopped"] == "the type check is red" and sh("status", "--porcelain", cwd=SCR) == "",
          "the tries a step used before it came to a sub build are written where the next brief and the step's record read them, once, and kept out of git", back)

    # a sub build's worktree: off main as it is once the build it came from has landed, the unfinished work merged in,
    # and a finished step that was taken out of that build put back (its take-out commit is on main)
    B = build("bw", [step("wa"), step("wf"), step("wc")])
    finish(B, "wa", {"wa.py": "a\n"})
    finish(B, "wc", {"wc.py": "uses f\n"})
    half(B, "wf", {"wf.py": "half\n"})
    r = subbuild.move(B, "wf", "it crashed", stop=NO_RUNS)["record"]
    B["moved"] = subbuild.with_record(B, r)
    r = subbuild.second_look(B, r, ["wc"], stop=NO_RUNS)["record"]
    sh("push", "-q", "origin", "claude/pv1-bw:main", cwd=SCR)   # the build lands: main holds wa, and wc taken out again
    sh("fetch", "-q", "origin", cwd=SCR)
    check(files_at("origin/main") >= {"wa.py"} and not {"wc.py", "wf.py"} & files_at("origin/main"), "(the build landed without the two steps that left)", sorted(files_at("origin/main")))
    SW = {"id": "sub1-bw", "parentId": "bw", "origin": {"failedStep": "wf", "why": "it crashed", "branch": r["branch"], "tries": one_try},
          "steps": [{**step("h1"), "covers": ["wf"]}, {**step("h2", after=["h1"]), "covers": ["wc"]}], "planSteps": [step("wf"), step("wc")]}
    made = jam.sub_worktree(SW)
    swt_ = together.build_dir("sub1-bw")
    check(made["made"] and made["merged"] and made["back"] == ["wc"] and not made["note"] and (swt_ / "wf.py").read_text() == "half\n" and (swt_ / "wc.py").read_text() == "uses f\n"
          and (swt_ / "wa.py").exists() and sh("status", "--porcelain", cwd=swt_) == "" and sh("rev-parse", "--abbrev-ref", "HEAD", cwd=swt_) == "claude/pv1-sub1-bw",
          "a sub build's worktree starts from main, with the unfinished work merged in and the finished step that was taken out put back (its steps designed again)", made)
    again = jam.sub_worktree(SW)
    check(again == {"made": False, "merged": False, "back": [], "note": ""}, "a worktree that is there is left as it is", again)
    gone_br = jam.sub_worktree({"id": "sub1-bv", "parentId": "bv", "origin": {"failedStep": "x", "branch": "claude/pv1-sub1-bv-kept"}, "steps": [step("x")]})
    check(gone_br["made"] and not gone_br["merged"] and "is not on this host" in gone_br["note"] and files_at("claude/pv1-sub1-bv") == files_at("origin/main"),
          "a kept branch that is not on this host: the worktree is main, and the note says so (the step's brief says where the work is)", gone_br)
    check(subbuild.drop_kept({"branch": r["branch"]}) is True and not has_ref(f"refs/heads/{r['branch']}") and subbuild.drop_kept({"branch": r["branch"]}) is False
          and subbuild.drop_kept({"branch": "claude/pv1-bw"}) is False and has_ref("refs/heads/claude/pv1-bw") and (swt_ / "wf.py").exists(),
          "a landed sub build's kept branch is removed; nothing but a kept branch ever is")
finally:
    subbuild.HOOK = None
    shutil.rmtree(TMP, ignore_errors=True)

print(f"host/test_subbuild.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
