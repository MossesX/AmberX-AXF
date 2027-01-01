"""A step's tries (host/tries.py, build p-7955f404): finished work counts, not-the-step's deaths are no failed try, and
every try goes a different way.

    python3 apps/devconsole/plugins/pipeline/host/test_tries.py

On a scratch git repo, with a stand-in for the worker accounts router (the real recognition in jam.account_out calls
it). No console, no GitHub, no model. Fails when:
- finished, committed work whose own tests pass, left by a stopped run, is not taken as done
- uncommitted work, work with nothing committed, work whose tests fail, or work with no test of its own is taken as done
- a run's own log, raw stream and try notes count as uncommitted work
- a sign-in failure, a usage limit, a server restart or a launch that never started counts as a failed try
- a crash, a failed exit or a hung run is let off as not the step's
- a try's record has other names than n, did, stopped, next
- the third try's brief does not hold both earlier tries, does not start with why the last one failed, does not ask
  for another way (or to keep the work when only the run died), or does not say where to name what it does differently
- what a try wrote in its try file is not read back into the record's "next", or the step's lines miss a try

The wiring (`wiring`): the pipeline's own path, host `collect` and host/jam.py's real `start`, briefs and try records,
on a scratch git worktree with real commits, refs and tests. Stood in for: Build Studio (a small object that keeps a
step's status, result and tries), the launch plan, the launch itself (recorded, with its brief written, never started),
the launcher's session-end lines (written by the test) and the router. Fails when:
- finished, committed work whose tests pass, left by a run the hang check stopped or by one that ended badly, is not
  reported done at once, or a try is started after it; or red or uncommitted work is taken as done
- a sign-in failure or a run stopped from outside (a server restart) counts as a failed try (a later stage is started,
  a try is written down), is not started again, or a run stopped from outside is started again without end
- the second try's brief does not start with why the first failed, or the third try's brief does not hold both
  earlier ones with what each did and why it stopped, or does not say where to name what it does differently
- the fix run's brief and the brief of the run after it are not built the same way
- the step's record does not hold a line for each try ({"n", "did", "stopped", "next"}, exactly), also after a restart
  (a new Build Studio stand-in, and a process of its own reading what was kept)
- a try's own note (its try file) counts as a file the step changed, or an earlier trip's notes are read as this one's
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import host as PV  # noqa: E402
from host import hang, jam, launcher, tries  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="pv-tries-"))
FAILS: list[str] = []


def check(ok: bool, what: str, detail: str = "") -> None:
    print(("ok   " if ok else "FAIL ") + what + ("" if ok else f"\n     {detail[:600]}"))
    if not ok:
        FAILS.append(what)


def sh(*xs: str, cwd: Path) -> str:
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *xs], cwd=cwd, capture_output=True,
                          text=True, check=True).stdout.strip()


def repo(name: str) -> tuple[Path, str]:
    wt = TMP / name
    wt.mkdir()
    sh("init", "-q", "-b", "main", cwd=wt)
    (wt / "base.txt").write_text("base\n")
    sh("add", "-A", cwd=wt)
    sh("commit", "-qm", "base", cwd=wt)
    return wt, sh("rev-parse", "HEAD", cwd=wt)


def commit(wt: Path, files: dict[str, str], msg: str = "work") -> None:
    for f, text in files.items():
        (wt / f).parent.mkdir(parents=True, exist_ok=True)
        (wt / f).write_text(text)
    sh("add", "-A", cwd=wt)
    sh("commit", "-qm", msg, cwd=wt)



# ── the wiring: collect and jam.py ────────────────────────────────────────────────────────────────────────────────

class Studio:
    """Build Studio, as far as collect asks it: the brake, the running builds, and reports (kept, and put on the step:
    its status, result and tries)."""

    def __init__(self) -> None:
        self.paused, self.builds, self.reports = False, [], []

    def control(self) -> dict:
        return {"paused": self.paused}

    def running(self) -> list[dict]:
        return [b for b in self.builds if b["status"] == "building"]

    def parallel_groups(self, bid: str) -> list[list[str]]:
        return [[st["id"]] for b in self.builds if b["id"] == bid for st in b["steps"]]

    def report(self, rep: dict, by: str = "") -> dict:
        self.reports.append(rep)
        b = next(x for x in self.builds if x["id"] == rep["id"])
        for r in rep.get("steps") or []:
            st = next(x for x in b["steps"] if x["id"] == r["id"])
            st.update({k: r[k] for k in ("status", "result", "tries") if k in r})
        return {"ok": True}


def wiring() -> None:
    pv1, hd = TMP / "pv1", TMP / "headless"
    (pv1 / "briefs").mkdir(parents=True)
    hd.mkdir()
    os.environ.update(AXF_PIPELINE_V1_DIR=str(pv1), AXF_HEADLESS_DIR=str(hd), FAKE_HIT="")
    studio, launched = Studio(), []
    keep = {"studio": PV.studio, "plan": launcher.launch_plan, "start": launcher.start_step, "roots": hang._roots, "tmux": hang.TMUX}
    PV.studio = lambda: studio
    hang.TMUX = ["tmux", "-L", f"axf-tries-test-{os.getpid()}"]   # never the tmux the real runs live in
    hang._roots = lambda run: set()                                 # no run is going here: nothing to look for
    launcher.launch_plan = lambda b, sid, apart=False: {
        "build": b["id"], "step": sid, "name": f"pv1-{b['id']}-{sid}", "worktree": str(pv1 / "worktrees" / b["id"]), "branch": f"claude/pv1-{b['id']}",
        "briefFile": str(pv1 / "briefs" / f"{b['id']}-{sid}.md"), "brief": "Build the grid.\n\nDone means:\n1. The grid is there.", "model": "opus", "modelId": "opus"}

    def start_step(plan: dict) -> dict:   # the launch, recorded: its brief is written, nothing is started
        Path(plan["briefFile"]).write_text(plan["brief"])
        launched.append(plan)
        return {"since": plan.get("since") or "", "name": plan["name"], "pid": 0}
    launcher.start_step = start_step

    def build(bid: str, files: list[str] | None = None) -> tuple[Path, str, str]:
        """A building build of one running step on its first try, in a worktree of its own repo. → (worktree, start commit, run name)"""
        wt = pv1 / "worktrees" / bid
        wt.mkdir(parents=True)
        sh("init", "-q", "-b", f"claude/pv1-{bid}", cwd=wt)
        (wt / "base.txt").write_text("base\n")
        sh("add", "-A", cwd=wt)
        sh("commit", "-qm", "base", cwd=wt)
        since = sh("rev-parse", "HEAD", cwd=wt)
        sh("update-ref", f"refs/pv1/s-{bid}", since, cwd=wt)          # the step's start commit, as launcher.start_step keeps it
        launcher.exclude_own_files(wt)
        name = f"pv1-{bid}-s-{bid}"
        (pv1 / "briefs" / f"{bid}-s-{bid}.md").write_text("Build the grid.")
        (wt / f"{name}.log").write_text("# login w1 (w1@x) · subscription (saved)\nworking on the grid\n")
        studio.builds.append({"id": bid, "title": bid, "status": "building", "steps": [
            {"id": f"s-{bid}", "title": "the grid", "status": "running", "result": "try 1 of 3: started on opus", **({"files": files} if files else {})}]})
        return wt, since, name

    def ends(name: str, code: int, kind: str = "crash", account: str = "") -> None:
        """The launcher's session-end line of a run, a moment after its brief was written."""
        at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 2))
        with open(hd / "events.jsonl", "a") as fh:
            fh.write(json.dumps({"event": "session-end", "name": name, "at": at, "exit": code, "kind": kind, **({"account": account} if account else {})}) + "\n")

    def step(bid: str) -> dict:
        return next(b for b in studio.builds if b["id"] == bid)["steps"][0]

    def refs(wt: Path) -> list[str]:
        return [r.rsplit("/", 1)[-1] for r in sh("for-each-ref", "--format=%(refname)", "refs/pv1-jam/", cwd=wt).split()]

    try:
        # ── finished work from a stopped run is taken as done ───────────────────────────────────────────────────────
        wt, since, name = build("b-done", ["mod/thing.py", "mod/test_thing.py"])
        commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": GOOD_TEST})
        jam.hung_mark(wt, name, "the run was silent for 5 min (no output, no file written, no processor time used); it was stopped")   # the hang check's stop
        n0 = len(launched)
        r = PV.collect("b-done")
        f = (r["finished"] or [{}])[0]
        check(f.get("status") == "done" and f.get("stage") == "t1" and f.get("hung") and not r["retried"] and len(launched) == n0 and not refs(wt),
              "collect: finished work from a stopped run is taken as done, and nothing is built again", json.dumps(r)[:900])
        check(step("b-done")["status"] == "done" and "taken as done" in step("b-done")["result"] and "its own tests pass" in step("b-done")["result"]
              and "tries" not in step("b-done"), "the step's result says so, and no try is written down", str(step("b-done")))
        check(studio.reports[-1]["steps"][0].get("files") == ["mod/test_thing.py", "mod/thing.py"], "its files are reported as the step's", str(studio.reports[-1]))

        wt, since, name = build("b-done2")
        commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": GOOD_TEST})
        ends(name, 1)                                                   # the run ended badly after its work was finished
        r = PV.collect("b-done2")
        check((r["finished"] or [{}])[0].get("status") == "done" and not r["retried"] and "exit 1" in step("b-done2")["result"],
              "collect: finished work from a run that ended badly is taken as done too", json.dumps(r)[:900])

        wt, since, name = build("b-red")
        commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": RED_TEST})
        jam.hung_mark(wt, name, "the run was silent for 5 min; it was stopped")
        r = PV.collect("b-red")
        rt = (r["retried"] or [{}])[0]
        check(rt.get("next") == "t2" and not r["finished"] and step("b-red")["status"] == "running" and "tests fail" in launched[-1]["brief"],
              "collect: stopped work whose own tests fail is a failed try, and the next brief says what was left", json.dumps(r)[:900])

        # ── a sign-in failure is no failed try ──────────────────────────────────────────────────────────────────────
        wt, since, name = build("b-login")
        ends(name, 1, account="w1")
        os.environ["FAKE_HIT"] = "auth"
        n0 = len(launched)
        r = PV.collect("b-login")
        os.environ["FAKE_HIT"] = ""
        rt = (r["retried"] or [{}])[0]
        check(rt.get("stage") == "t1" and "next" not in rt and not refs(wt) and len(launched) == n0 + 1 and launched[-1]["name"] == name,
              "collect: a sign-in failure is no failed try: the same stage is started again", json.dumps(r)[:900])
        check("no try was used" in step("b-login")["result"] and step("b-login")["status"] == "running" and "tries" not in step("b-login")
              and not tries.try_file(wt, name).exists(), "and no try is written down for it", str(step("b-login")))

        # ── a run stopped from outside (a server restart) is no failed try, and never a spin ────────────────────────
        wt, since, name = build("b-restart")
        seen = []
        for _ in range(jam.RESTARTS + 1):
            ends(name, 143, "stopped")
            r = PV.collect("b-restart")
            seen.append((r["retried"] or [{}])[0])
            time.sleep(1.1)   # the next end line is a later one
        check([x.get("restart") for x in seen[:-1]] == list(range(1, jam.RESTARTS + 1)) and all(x.get("stage") == "t1" and "next" not in x for x in seen[:-1]),
              "collect: a run stopped from outside is started again on the same stage, no try used", json.dumps(seen)[:900])
        check(seen[-1].get("next") == "t2" and refs(wt) == ["t2"], f"after {jam.RESTARTS} in a row it is a failed try (never a spin)", json.dumps(seen[-1])[:600])
        check("Keep the work it left and finish it" in launched[-1]["brief"] and "Pick another way" not in launched[-1]["brief"],
              "and since only the run died, the next try is told to keep the work and finish it", launched[-1]["brief"][:500])

        # ── every try goes another way: the briefs, and the step's record ───────────────────────────────────────────
        wt, since, name = build("b-ways", ["mod/grid.py", "mod/test_grid.py"])
        base = name
        (wt / "mod").mkdir()
        (wt / "mod/grid.py").write_text("raw table\n")                 # try 1 left its work uncommitted and ended badly
        (wt / f"{name}.log").write_text("working on the grid\nbuilt the grid with a raw table\n")
        ends(name, 1)
        r = PV.collect("b-ways")
        t2 = jam.run_name(base, "t2")
        b2 = launched[-1]["brief"]
        why1 = "the run ended with exit 1 (crash)"
        check(launched[-1]["name"] == t2 and launched[-1]["since"] == since and b2.startswith(f"Try 2. Why the last try (try 1) failed: {why1}"),
              "collect: the second try's brief starts by saying why the first failed", b2[:400])
        check("What it left: nothing was committed" in b2 and "would do differently" not in b2 and "Pick another way" in b2 and str(tries.try_file(wt, t2)) in b2 and "DIFFERENT:" in b2
              and "Build the grid." in b2 and hang.BRIEF_LINES in b2 and since in b2,
              "it says what was left, asks for another way, where to name what it does differently, and keeps the step's brief", b2)
        got = step("b-ways").get("tries") or []
        check(len(got) == 1 and list(got[0]) == ["n", "did", "stopped", "next"] and got[0]["n"] == 1 and got[0]["did"] == "built the grid with a raw table"
              and got[0]["stopped"] == why1 and "try 2 of 3" in got[0]["next"], "the step's record holds try 1: what it did, why it stopped, what the next one does", str(got))

        tries.try_file(wt, t2).write_text("CAUSE: the raw table broke the theme check\nDIFFERENT: uses the DataGrid library instead of a raw table\n"
                                          "DID: moved the grid onto DataGrid, the column widths test still fails\n")
        commit(wt, {"mod/grid.py": "DataGrid\n", "mod/test_grid.py": RED_TEST})
        check(not [x for x in launcher.changed_files(wt, since) if x.endswith(".try.md")], "a try's own note is never a file the step changed", str(launcher.changed_files(wt, since)))
        time.sleep(1.1)
        ends(t2, 1)
        r = PV.collect("b-ways")
        t3 = jam.run_name(base, "t3")
        b3 = launched[-1]["brief"]
        why2 = "the run ended with exit 1 (crash)"
        check(launched[-1]["name"] == t3 and b3.startswith(f"Try 3. Why the last try (try 2) failed: {why2}"), "collect: the third try's brief starts with why the second failed", b3[:300])
        check("Try 1: did built the grid with a raw table; stopped: " + why1 in b3 and "Try 2: did moved the grid onto DataGrid, the column widths test still fails; stopped: " + why2 in b3
              and "the next one said it would do differently: uses the DataGrid library" in b3,
              "the third try's brief holds both earlier ones: what each did, why it stopped, what was done differently", b3)
        check("its own tests fail: mod/test_grid.py" in b3 and "required" in b3 and str(tries.try_file(wt, t3)) in b3, "and what the second left, and that it must name what it does differently", b3[:600])
        got = step("b-ways").get("tries") or []
        check([t["n"] for t in got] == [1, 2] and all(list(t) == ["n", "did", "stopped", "next"] for t in got)
              and got[0]["next"].startswith("uses the DataGrid library") and got[1]["did"].startswith("moved the grid onto DataGrid"),
              "the step's record holds a line for each try, and try 1's 'next' is what try 2 said it does differently", str(got))
        lines = (r["retried"] or [{}])[0].get("lines") or []
        check(len(lines) == 2 and lines[0].startswith("Try 1: built the grid") and "Stopped: " in lines[0] and "Next: uses the DataGrid" in lines[0],
              "collect's entry shows the step's line for each try", "\n".join(lines))

        # a restart: nothing of the pipeline's process is left, Build Studio's record of the step is read fresh
        before = [dict(t) for t in got]
        fresh = Studio()
        fresh.builds.append({"id": "b-ways", "title": "b-ways", "status": "building", "steps": [
            {"id": "s-b-ways", "title": "the grid", "status": "running", "result": step("b-ways")["result"], "files": ["mod/grid.py", "mod/test_grid.py"]}]})
        studio = fresh
        PV._WATCH.clear()
        out = subprocess.run([sys.executable, "-c", "import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom pathlib import Path\nfrom host import jam\n"
                              "print(json.dumps(jam.try_records(Path(sys.argv[2]), sys.argv[3], 't2')))", str(HERE.parent), str(wt), base],
                             capture_output=True, text=True, timeout=60)
        check(out.returncode == 0 and json.loads(out.stdout or "null") == before, "a process of its own reads the same tries back (they were saved, not remembered)", out.stdout + out.stderr)
        tries.try_file(wt, t3).write_text("DIFFERENT: fixes the column widths with fixed cell widths\nDID: set fixed cell widths, one row still wraps\n")
        time.sleep(1.1)
        ends(t3, 1)
        r = PV.collect("b-ways")
        got = step("b-ways").get("tries") or []
        check([t["n"] for t in got] == [1, 2, 3] and got[:2] == [{**before[0]}, {**before[1], "next": "fixes the column widths with fixed cell widths"}]
              and got[2]["did"].startswith("set fixed cell widths") and got[2]["stopped"] and "fix run" in got[2]["next"],
              "after a restart the step's record holds a line for each try", str(got))
        fx = launched[-1]
        check(fx["name"] == jam.run_name(base, "fix") and fx["brief"].startswith("Try 4. Why the last try (try 3) failed:") and fx["brief"].count("- Try ") == 3
              and "You do not do the step" in fx["brief"] and str(tries.try_file(wt, fx["name"])) in fx["brief"],
              "the fix run's brief is built the same way: why the last failed, all three tries, where to name what it does differently", fx["brief"][:700])

        time.sleep(1.1)
        (wt / f"{fx['name']}.log").write_text("The theme check reads a stale build.\nCleared the stale build folder.\n")
        ends(fx["name"], 0, "done")
        r = PV.collect("b-ways")
        t4 = launched[-1]
        check(t4["name"] == jam.run_name(base, "t4") and t4["brief"].startswith("Try 5. Why the last try (try 4) failed:") and t4["brief"].count("- Try ") == 4
              and "Try 4: did Cleared the stale build folder." in t4["brief"] and "Cleared the stale build folder." in t4["brief"].split("The end of the last try's log:")[1]
              and "keep it and finish it" in t4["brief"] and "Build the grid." in t4["brief"],
              "and so is the brief of the run after it: every try so far, what the fix run said, the step's brief", t4["brief"][:900])
        check(len(step("b-ways").get("tries") or []) == 4, "the fix run has its line too", str(step("b-ways").get("tries")))

        time.sleep(1.1)
        ends(t4["name"], 1)
        r = PV.collect("b-ways")
        f = (r["finished"] or [{}])[0]
        got = step("b-ways").get("tries") or []
        check(f.get("status") == "failed" and step("b-ways")["status"] == "failed" and [t["n"] for t in got] == [1, 2, 3, 4, 5] and got[-1]["next"] == ""
              and len(f.get("lines") or []) == 5, "a step that failed for good keeps the line of every try, the last one with no next", str(got))

        # ── a first try starts with none of an earlier trip's notes ─────────────────────────────────────────────────
        jam.clear_tries(wt, base)
        check(not list(wt.glob("*.try.md")), "a step sent again starts with no try notes of the trip before")
        import inspect
        check("jam.clear_tries(" in inspect.getsource(PV.run_step), "and run_step clears them before a first try")
    finally:
        PV.studio, launcher.launch_plan, launcher.start_step, hang._roots, hang.TMUX = keep["studio"], keep["plan"], keep["start"], keep["roots"], keep["tmux"]


GOOD_TEST = "import sys\nsys.exit(0)\n"
RED_TEST = "import sys\nprint('boom')\nsys.exit(1)\n"

# the stand-in router: `hit` answers what FAKE_HIT says (auth | usage | nothing), the way claude-workers.mjs does
router = TMP / "workers.mjs"
router.write_text("const a = process.argv.slice(2);\n"
                  "if (a[0] === 'hit') { const k = process.env.FAKE_HIT || ''; if (k) console.log(k); }\n")
os.environ["AXF_PIPELINE_WORKERS"] = str(router)

try:
    # ── what a run left ──────────────────────────────────────────────────────────────────────────────────────────
    wt, since = repo("finished")
    commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": GOOD_TEST})
    (wt / "step-run.log").write_text("working…\n")        # the run's own log, raw stream and try notes are left about
    (wt / "step-run.jsonl").write_text("{}\n")
    (wt / "step-run-t2.try.md").write_text("DID: x\n")
    got = tries.left(wt, since, files=["mod/thing.py", "mod/test_thing.py"])
    check(got["done"], "finished work from a stopped run is taken as done", str(got))
    check([t["test"] for t in got["tests"]] == ["mod/test_thing.py"], "only the tests of the files the step changed ran", str(got["tests"]))
    check(not got["uncommitted"], "a run's own log, raw stream and try notes are not uncommitted work", str(got["uncommitted"]))

    (wt / "mod/thing.py").write_text("x = 2\n")
    got = tries.left(wt, since)
    check(not got["done"] and "uncommitted" in got["why"] and "mod/thing.py" in got["why"], "uncommitted work is not taken as done", str(got))
    got = tries.left(wt, since, files=["other/file.py"])
    check(got["done"], "an uncommitted file outside the step's list is not this step's", str(got))

    wt, since = repo("red")
    commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": RED_TEST})
    got = tries.left(wt, since)
    check(not got["done"] and "tests fail" in got["why"] and "mod/test_thing.py" in got["why"], "red work is not taken as done", str(got))

    wt, since = repo("slow")
    commit(wt, {"mod/thing.py": "x = 1\n", "mod/test_thing.py": "import time\ntime.sleep(30)\n"})
    got = tries.left(wt, since, timeout_s=1)
    check(not got["done"] and "time limit" in got["why"], "a test over its time limit is stopped and fails", str(got))

    wt, since = repo("nothing")
    got = tries.left(wt, since)
    check(not got["done"] and "nothing was committed" in got["why"], "nothing committed is not done", str(got))
    commit(wt, {"mod/thing.py": "x = 1\n"})
    got = tries.left(wt, since)
    check(not got["done"] and "no test" in got["why"], "committed work with no test of its own is not taken as done", str(got))
    got = tries.left(wt, since, tests=[f"{sys.executable} -c pass"])
    check(got["done"], "the tests the caller names are the ones that run", str(got))
    check(not tries.left(wt, "")["done"], "an unknown start commit is not done")

    # ── how a run ended ──────────────────────────────────────────────────────────────────────────────────────────
    wt, _ = repo("ends")
    (wt / "run.log").write_text("# login w1 (w1@x) · subscription (saved)\nerror\n")
    os.environ["FAKE_HIT"] = "auth"
    e = tries.sort_end(wt, "run", {"exit": 1, "kind": "crash", "account": "w1"})
    check(not e["own"] and e["kind"] == "sign-in" and e.get("account") == "w1", "a sign-in failure is no failed try", str(e))
    os.environ["FAKE_HIT"] = "usage"
    e = tries.sort_end(wt, "run", {"exit": 1, "kind": "crash"})
    check(not e["own"] and e["kind"] == "usage" and e.get("account") == "w1", "a usage limit is no failed try (account from the log's login line)", str(e))
    os.environ["FAKE_HIT"] = ""
    e = tries.sort_end(wt, "run", {"exit": 143, "kind": "stopped"})
    check(not e["own"] and e["kind"] == "restart", "a server restart is no failed try", str(e))
    e = tries.sort_end(wt, "run", {"exit": jam.MISSING_EXIT, "kind": "missing", "note": "never started"})
    check(not e["own"] and e["kind"] == "never-started", "a launch that never started is no failed try", str(e))
    e = tries.sort_end(wt, "run", None, result="launch failed (try 1 of 3), trying again on the next pass: x")
    check(not e["own"] and e["kind"] == "never-started", "a failed launch is no failed try", str(e))
    e = tries.sort_end(wt, "run", {"exit": 1, "kind": "crash"})
    check(e["own"] and e["kind"] == "step", "a crash is the step's own failure", str(e))
    e = tries.sort_end(wt, "run", {"exit": jam.HUNG_EXIT, "kind": "hung", "note": "the run wrote nothing for 15 min and was stopped"})
    check(e["own"] and "wrote nothing" in e["why"], "a hung run stays the step's own failure", str(e))
    os.environ["AXF_PIPELINE_WORKERS"] = "off"
    e = tries.sort_end(wt, "run", {"exit": 1, "kind": "crash"})
    check(e["own"], "with no router a failed run stays the step's (today's recognition, not loosened)", str(e))
    os.environ["AXF_PIPELINE_WORKERS"] = str(router)

    # ── records, the next brief and the step's lines ─────────────────────────────────────────────────────────────
    r = tries.record(1, "built the grid with a raw table", "its own tests fail: test_grid.py (exit 1)", "uses the DataGrid library")
    check(sorted(r) == sorted(tries.FIELDS) == sorted(["n", "did", "stopped", "next"]), "a try's record has exactly n, did, stopped, next", str(r))

    wt, since = repo("briefs")
    base = "p-x-step-s1"
    t1, t2, t3 = (jam.run_name(base, f"t{i}") for i in (1, 2, 3))
    tries.try_file(wt, t1).write_text("DID: built the grid with a raw table\n")
    tries.try_file(wt, t2).write_text("CAUSE: the raw table broke the theme check\nDIFFERENT: uses the DataGrid library instead of a raw table\n"
                                      "DID: moved the grid onto DataGrid, the column widths test still fails\n")
    (wt / f"{t2}.log").write_text("running tests\nFAIL column widths\n")
    tries.try_file(wt, t3).write_text("DIFFERENT: fixes the column widths with fixed cell widths\n")
    why1, why2 = "the theme check failed on a raw table", "its own tests fail: test_grid.py (exit 1)"
    recs = tries.records(wt, base, [why1, why2])
    check(len(recs) == 2 and recs[0]["next"].startswith("uses the DataGrid library") and recs[1]["next"].startswith("fixes the column widths"),
          "what a try writes is read back into the try before it as its 'next'", str(recs))
    check(recs[1]["did"].startswith("moved the grid onto DataGrid"), "a try's own DID line is its 'did'", str(recs))

    brief = tries.next_brief("Build the grid.", 3, recs, since, tries.try_file(wt, t3),
                             last={"own": True, "kind": "step", "why": why2}, log=jam.log_tail(wt, t2))
    check(brief.startswith("Try 3. Why the last try (try 2) failed: " + why2), "the next try starts by saying why the last one failed", brief[:300])
    check("Try 1: did built the grid with a raw table" in brief and why1 in brief and "Try 2: did moved the grid onto DataGrid" in brief and why2 in brief,
          "the third try's brief holds both earlier ones", brief)
    check("Pick another way" in brief, "a wrong way asks for another one", brief[:400])
    check(str(tries.try_file(wt, t3)) in brief and "DIFFERENT:" in brief and "required" in brief, "the brief says it must name what it does differently, and where", brief)
    check("Build the grid." in brief and "FAIL column widths" in brief and since in brief, "the brief keeps the step's brief, the last log and the start commit")

    died = tries.next_brief("Build the grid.", 2, recs[:1], since, tries.try_file(wt, t2),
                            last={"own": False, "kind": "restart", "why": tries.SAY["restart"]})
    check("Keep the work it left and finish it" in died and "Pick another way" not in died, "when only the run died, the work is kept and finished", died[:500])

    lines = tries.step_lines(recs)
    check(len(lines) == 2 and lines[0].startswith("Try 1: built the grid") and "Stopped: " + why1 in lines[0] and "Next: uses the DataGrid" in lines[0],
          "the step shows a line for each try: what it did, why it stopped, what the next does differently", "\n".join(lines))

    wiring()
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"\n{'FAILED: ' + str(len(FAILS)) if FAILS else 'all passed'}")
sys.exit(1 if FAILS else 0)
