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

from host import jam, tries  # noqa: E402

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
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"\n{'FAILED: ' + str(len(FAILS)) if FAILS else 'all passed'}")
sys.exit(1 if FAILS else 0)
