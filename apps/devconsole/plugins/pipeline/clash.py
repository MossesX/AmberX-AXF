"""If two steps change the same file anyway, it is caught and nothing is lost (Dec 27 2026).

The same scenarios, with the same expected answers, for both copies of the pipeline: this file is kept word for word
the same in Pipeline v1 (the old console) and in the new console's pipeline, and each copy's test.py runs it against its
own code. Nothing of the other copy is read.

    run(PV, check, tmp)   PV = the pipeline module (launcher, jam, together, run_step, collect), check(ok, name)

A real scratch repo with a bare origin, the real run_step and collect, a stand-in for the headless launcher (it runs the
shell lines the test gives each run, and ends when the test says so) and a Build Studio that keeps what it is told.
Covers: steps side by side each in a worktree of their own; a clean merge in one file (both kept, the quick checks);
a real conflict (the step that finished first is kept, the other runs again on top of it with what clashed in its
brief, counted apart from its tries, its first work kept); two conflicts in one round; a step that fails while another
is being run again (it leaves for a sub build after its one failed try, host/subbuild.py; the re-run goes on); a clash past the cap; the quick checks themselves; what a step changed beyond its forecast; and
that nothing is left behind afterwards.
"""
from __future__ import annotations

import os
import shutil
import signal
import subprocess
import time
from pathlib import Path
from typing import Any, Callable

STUB = """#!/usr/bin/env bash
# stand-in for deploy/claude-headless.sh: runs the lines the test wrote for this run name in the run's folder, writes
# its log, waits until the test lets it end, then writes the launcher's own end line
name="$2"; brief="$4"; log="$6"; d="$AXF_HEADLESS_DIR"
cp "$brief" "$d/$name.brief"; pwd > "$d/$name.cwd"; echo "$name" >> "$d/launches"
ex=0
if [ -f "$d/cmd-$name" ]; then bash "$d/cmd-$name" >/dev/null 2>&1 || ex=$?; fi
echo "$name ran (exit $ex)" > "$log"
t0=$SECONDS   # ends by itself when its test or its folder is gone, or after 15 minutes (a test killed outright)
while [ ! -f "$d/go-$name" ]; do
  { [ -d "$d" ] && kill -0 "${STUB_OWNER_PID:-$$}" 2>/dev/null && [ $((SECONDS - t0)) -lt "${STUB_MAX_S:-900}" ]; } || exit 0
  sleep 0.05
done
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$d/events.jsonl"
"""
SHARED = "".join(f"line {n}\n" for n in range(1, 21))


def end_standins(hd: Path) -> list[int]:
    """End this run's stand-ins, and only those: every process whose environment names this run's own launcher folder
    (a fresh folder under the test's temp dir), so never a real build, a session or another test's run."""
    mark, ended = f"AXF_HEADLESS_DIR={hd}".encode(), []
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
                ended.append(pid)
            except ProcessLookupError:
                pass
        time.sleep(0.05)
    return ended


def sh(*args: str, cwd: Path) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise AssertionError(f"git {' '.join(args)}: {r.stderr.strip()[:300]}")
    return r.stdout.strip()


def scratch(tmp: Path) -> tuple[Path, Path, Path]:
    """(the checkout worktrees are made from, the pipeline's data dir, the launcher's dir)."""
    base = tmp / "clash"
    shutil.rmtree(base, ignore_errors=True)
    seed, bare, data, hd = base / "seed", base / "origin.git", base / "data", base / "headless"
    files = {"src/a.py": "a = 1\n", "src/b.py": "b = 1\n", "src/c.py": "c = 1\n", "src/shared.txt": SHARED,
             "src/conf.json": '{\n  "a": 1\n}\n', "_claude/THREADS.md": "# Threads\n", "tracker.json": "{}\n",
             ".gitignore": "_claude/builds/*\n!_claude/builds/reports/\n"}
    for p, body in files.items():
        (seed / p).parent.mkdir(parents=True, exist_ok=True)
        (seed / p).write_text(body)
    sh("init", "-q", "-b", "main", cwd=seed)
    for k, v in (("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")):
        sh("config", k, v, cwd=seed)
    sh("add", "-A", cwd=seed)
    sh("commit", "-q", "-m", "seed", cwd=seed)
    sh("init", "-q", "--bare", "-b", "main", str(bare), cwd=base)
    sh("remote", "add", "origin", str(bare), cwd=seed)
    sh("push", "-q", "origin", "main", cwd=seed)
    sh("fetch", "-q", "origin", cwd=seed)
    (data / "worktrees").mkdir(parents=True)
    hd.mkdir()
    return seed, data, hd


def run(PV: Any, check: Callable[..., None], tmp: Path) -> dict[str, Any]:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1500]}")
        check(bool(ok), name)

    L, J, T = PV.launcher, PV.jam, PV.together
    seed, data, hd = scratch(tmp)
    stub, gh = hd / "stub.sh", hd / "gh"
    stub.write_text(STUB)
    gh.write_text("#!/bin/bash\nexit 0\n")
    stub.chmod(0o755)
    gh.chmod(0o755)
    env = {"AXF_PIPELINE_V1_DIR": str(data), "AXF_PIPELINE_REPO": str(seed), "AXF_PIPELINE_HEADLESS": str(stub), "AXF_HEADLESS_DIR": str(hd),
           "AXF_PIPELINE_GH": str(gh), "AXF_PIPELINE_WORKERS": "off", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "STUB_OWNER_PID": str(os.getpid())}
    before = {k: os.environ.get(k) for k in env}
    os.environ.update(env)

    class Studio:
        """Build Studio as run_step and collect need it: one building build, its groups, and every report kept."""

        keeps_clashes = True   # it keeps a report's `clash` and a step's `beyond`

        def __init__(self, b: dict[str, Any], groups: list[list[str]], paused: bool = False):
            self.b, self.groups, self.paused, self.reports = b, groups, paused, []

        def next(self, limit: int = 1) -> list[dict[str, Any]]:
            return []

        def running(self) -> list[dict[str, Any]]:
            return [self.b]

        def control(self) -> dict[str, Any]:
            return {"paused": self.paused}

        def parallel_groups(self, _id: str) -> list[list[str]]:
            return self.groups

        def report(self, rep: dict[str, Any], by: str = "") -> dict[str, Any]:
            self.reports.append(rep)
            for sr in rep.get("steps") or []:
                st = next(x for x in self.b["steps"] if x["id"] == sr["id"])
                st.update({k: sr[k] for k in ("status", "result", "files", "beyond") if k in sr})
            return {"ok": True, "item": self.b}

    old_studio = PV.studio
    now: dict[str, Studio] = {}
    PV.studio = lambda: now["s"]

    def build(bid: str, steps: list[dict[str, Any]], groups: list[list[str]]) -> Studio:
        b = {"id": bid, "title": f"Build {bid}", "status": "building",
             "steps": [{"status": "todo", "brief": f"Step: do {s['id']}", "title": f"do {s['id']}", **s} for s in steps]}
        now["s"] = Studio(b, groups)
        return now["s"]

    def cmd(name: str, lines: str) -> None:
        (hd / f"cmd-{name}").write_text(lines + "\n")

    def launched(name: str, n: int = 1) -> bool:
        for _ in range(200):
            f = hd / "launches"
            if f.exists() and f.read_text().split().count(name) >= n and (hd / f"{name}.cwd").exists():
                time.sleep(0.05)   # its lines have run by the time its log is there
                if (Path((hd / f"{name}.cwd").read_text().strip()) / f"{name}.log").exists():
                    return True
            time.sleep(0.05)
        return False

    def end(name: str) -> None:
        """Let a run end, and wait for its end line."""
        launched(name)
        (hd / f"go-{name}").write_text("")
        for _ in range(200):
            f = hd / "events.jsonl"
            if f.exists() and f'"name":"{name}"' in f.read_text():
                return
            time.sleep(0.05)
        raise AssertionError(f"{name} never ended")

    def start(s: Studio, *sids: str) -> dict[str, dict[str, Any]]:
        return {sid: PV.run_step(s.b["id"], sid) for sid in sids}

    def step(s: Studio, sid: str) -> dict[str, Any]:
        return next(x for x in s.b["steps"] if x["id"] == sid)

    def wt(bid: str) -> Path:
        return data / "worktrees" / bid

    def read(bid: str, rel: str) -> str:
        return (wt(bid) / rel).read_text()

    def clean(bid: str) -> bool:
        return sh("status", "--porcelain", cwd=wt(bid)) == "" and not (wt(bid) / ".git" / "MERGE_HEAD").exists()

    def n(bid: str, sid: str, c: int = 0, stage: str = "") -> str:
        base = T.run_base(bid, sid, c)
        return J.run_name(base, stage) if stage else base

    digest: dict[str, Any] = {}
    try:
        # ── the quick checks themselves ──────────────────────────────────────────────────────────────────────────────
        ck(T.check("a.json", b'{"a": 1}') == "" and "JSON" in T.check("a.json", b'{"a": 1,}'), "quick checks: a .json file must still parse")
        ck(T.check("a.py", b"x = 1\n") == "" and "compiles" in T.check("a.py", b"def f(:\n"), "quick checks: a .py file must still compile")
        ck("merge markers" in T.check("a.txt", b"<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n") and T.check("a.bin", b"\xff\xfe\x00") == "",
           "quick checks: merge markers left in a file are caught; a file that is not text is left alone")
        if shutil.which("node"):
            ck(T.check("a.mjs", b"export const a = 1;\n") == "" and "parses" in T.check("a.mjs", b"export const = ;\n"), "quick checks: a .mjs file must still pass node --check")

        # ── 1. a clean merge in one file ─────────────────────────────────────────────────────────────────────────────
        # two steps the splitter put side by side (their forecasts share no file); both also change src/shared.txt,
        # which neither named, in different places
        s = build("p-clean", [{"id": "s1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "s2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["s1", "s2"]])
        nd = "_claude/builds/notes/p-clean"   # each step's status and notes file: a folder git never commits
        cmd(n("p-clean", "s1"), f"echo 'a = 2' > src/a.py; sed -i 's/^line 2$/line 2 by s1/' src/shared.txt; mkdir -p {nd}; echo 'notes of s1' > {nd}/s1.md")
        cmd(n("p-clean", "s2"), f"echo 'b = 2' > src/b.py; sed -i 's/^line 19$/line 19 by s2/' src/shared.txt; mkdir -p {nd}; echo 'notes of s2' > {nd}/s2.md")
        got = start(s, "s1", "s2")
        ck(all(g.get("state") == "started" for g in got.values()), "side by side: both steps start", got)
        launched(n("p-clean", "s1")); launched(n("p-clean", "s2"))
        cw = {x: (hd / f"{n('p-clean', x)}.cwd").read_text().strip() for x in ("s1", "s2")}
        ck(cw["s1"] == str(T.step_dir("p-clean", "s1")) and cw["s2"] == str(T.step_dir("p-clean", "s2")) and cw["s1"] != cw["s2"],
           "side by side: each step works in a worktree of its own, never in the build's or another step's", cw)
        ck(read("p-clean", "src/a.py") == "a = 1\n" and read("p-clean", "src/shared.txt") == SHARED, "side by side: nothing reaches the build's worktree while the steps run")
        end(n("p-clean", "s1")); end(n("p-clean", "s2"))
        r = PV.collect("p-clean")
        ck(len(r["finished"]) == 2 and all(f.get("status") == "done" and f.get("ok") for f in r["finished"]) and not r["retried"],
           "clean merge: both steps are done in one pass, nothing runs again", r)
        sh_ = read("p-clean", "src/shared.txt")
        ck("line 2 by s1" in sh_ and "line 19 by s2" in sh_ and read("p-clean", "src/a.py") == "a = 2\n" and read("p-clean", "src/b.py") == "b = 2\n",
           "clean merge: the build's branch holds both steps' changes to the one file, and each step's own file", sh_)
        ck("merged cleanly" in step(s, "s2")["result"] and "src/shared.txt" in step(s, "s2")["result"] and "merged cleanly" not in step(s, "s1")["result"],
           "clean merge: the second step's result says it merged cleanly with another step's change, and in which file", [step(s, x)["result"] for x in ("s1", "s2")])
        ck(step(s, "s1").get("beyond") == ["src/shared.txt"] and step(s, "s2").get("beyond") == ["src/shared.txt"] and "src/shared.txt" in step(s, "s1")["files"],
           "forecast: the file each step changed beyond the splitter's list is told to Build Studio with the step", [step(s, x).get("beyond") for x in ("s1", "s2")])
        ck(not T.step_dir("p-clean", "s1").exists() and not T.step_dir("p-clean", "s2").exists() and clean("p-clean")
           and sh("branch", "--list", "claude/pv1-p-clean-step-*", cwd=seed) == "",
           "clean merge: the steps' own worktrees and branches are gone, the build's worktree is clean")
        ck((wt("p-clean") / f"{n('p-clean', 's1')}.log").exists(), "clean merge: a step's log is kept, in the build's worktree")
        ck(read("p-clean", f"{nd}/s1.md") == "notes of s1\n" and read("p-clean", f"{nd}/s2.md") == "notes of s2\n",
           "clean merge: each step's notes file (which git never commits) is carried into the build's worktree, not lost with the step's own")
        ck(T.clashes("s1") == 0 and T.clashes("s2") == 0 and not any("clash" in x for x in s.reports), "clean merge: no clash is counted or logged")
        digest["clean"] = sh_.count(" by ")

        # ── 2. a real conflict ───────────────────────────────────────────────────────────────────────────────────────
        # both rewrite the same line of a file neither named; the SECOND step of the plan finishes first
        s = build("p-real", [{"id": "r1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "r2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["r1", "r2"]])
        cmd(n("p-real", "r1"), "echo 'a = 3' > src/a.py; sed -i 's/^line 10$/line 10 by r1/' src/shared.txt")
        cmd(n("p-real", "r2"), "echo 'b = 3' > src/b.py; sed -i 's/^line 10$/line 10 by r2/' src/shared.txt")
        start(s, "r1", "r2")
        end(n("p-real", "r2")); time.sleep(1.1); end(n("p-real", "r1"))
        cmd(n("p-real", "r1", 1), "echo 'a = 3' > src/a.py; sed -i 's/^line 10 by r2$/line 10 by r2 and r1/' src/shared.txt")
        r = PV.collect("p-real")
        ck([f["step"] for f in r["finished"]] == ["r2"] and r["finished"][0]["status"] == "done", "real conflict: the step that finished first is in and done", r)
        again = r["retried"][0] if r["retried"] else {}
        ck(len(r["retried"]) == 1 and again.get("step") == "r1" and again.get("clash") == 1 and again.get("files") == ["src/shared.txt"] and again.get("with") == ["r2"],
           "real conflict: the other step runs again, and the answer says what clashed and with which step", r["retried"])
        ck("line 10 by r2" in read("p-real", "src/shared.txt") and "by r1" not in read("p-real", "src/shared.txt") and read("p-real", "src/b.py") == "b = 3\n"
           and read("p-real", "src/a.py") == "a = 1\n" and clean("p-real"),
           "real conflict: the build's branch holds the first step's work exactly, no half-made merge, nothing of the other step")
        kept = again.get("kept") or ""
        ck(kept and sh("rev-parse", T.clash_ref("r1", 1), cwd=seed) == kept and "line 10 by r1" in sh("show", f"{kept}:src/shared.txt", cwd=seed)
           and sh("show", f"{kept}:src/a.py", cwd=seed) == "a = 3",
           "real conflict: the other step's first work is not lost: it is kept as a commit under its clash ref")
        ck(step(s, "r1")["status"] == "running" and "Clash:" in step(s, "r1")["result"], "real conflict: the step stays running; its result says it clashed", step(s, "r1"))
        note = next((x for x in s.reports if x.get("clash")), {})
        words = (note.get("clash") or {}).get("text") or ""
        ck("step 1 (do r1) and step 2 (do r2) both changed the same lines of src/shared.txt" in words and "Step 2 (do r2) finished first and is kept" in words
           and "step 1 (do r1) runs again on top of it" in words and "not counted as a try" in words and "Cost:" in words and ("min" in words),
           "real conflict: the log says in plain words what clashed, which step is kept, which runs again and what it cost in time", words)
        ck(note.get("note") and note["clash"].get("costS") is not None and note["clash"].get("state") == "again", "real conflict: the build's note carries it too, with the cost in seconds", note)
        ck(launched(n("p-real", "r1", 1)), "real conflict: the re-run is a run of its own name", (hd / "launches").read_text())
        brief = (hd / f"{n('p-real', 'r1', 1)}.brief").read_text()
        ck(brief.startswith("Step: do r1") and T.MARK in brief and "src/shared.txt" in brief and kept in brief and "step 2 (do r2)" in brief and "Never undo or overwrite" in brief,
           "real conflict: the re-run's brief is the step's own, plus what clashed, with which step, and where its first work is", brief)
        ck((hd / f"{n('p-real', 'r1', 1)}.cwd").read_text().strip() == str(T.step_dir("p-real", "r1"))
           and "line 10 by r2" in (T.step_dir("p-real", "r1") / "src/shared.txt").read_text(),
           "real conflict: the re-run works on top of the step that finished first")
        ck(J.stage_of(wt("p-real"), "r1") == "t1" and T.clashes("r1") == 1, "real conflict: the re-run is counted apart: the step is still on its first try, with one clash re-run")
        r = PV.collect("p-real")
        ck(not r["finished"] and not r["retried"] and [w["step"] for w in r["waiting"]] == ["r1"], "real conflict: the next pass waits for the re-run, it starts nothing twice", r)
        end(n("p-real", "r1", 1))
        r = PV.collect("p-real")
        ck([f["step"] for f in r["finished"]] == ["r1"] and r["finished"][0]["status"] == "done" and step(s, "r1")["status"] == "done", "real conflict: the re-run is brought in and the step is done", r)
        ck("line 10 by r2 and r1" in read("p-real", "src/shared.txt") and read("p-real", "src/a.py") == "a = 3\n" and read("p-real", "src/b.py") == "b = 3\n" and clean("p-real"),
           "real conflict: in the end the build's branch holds both steps' work", read("p-real", "src/shared.txt"))
        ck(step(s, "r1")["result"].startswith("try 1 of") and "1 re-run after a clash" in step(s, "r1")["result"],
           "real conflict: the done step's result says try 1 and one re-run after a clash", step(s, "r1")["result"])
        fin = next((x for x in reversed(s.reports) if (x.get("clash") or {}).get("state") == "in"), {})
        ck("ran again after the clash and is in now" in ((fin.get("clash") or {}).get("text") or "") and "the re-run took" in fin["clash"]["text"],
           "real conflict: the log says when the step that ran again is in, and how long the re-run took", fin)
        ck(sorted(step(s, "r1")["files"]) == ["src/a.py", "src/shared.txt"], "real conflict: the step's files are what its re-run really changed", step(s, "r1")["files"])
        digest["real"] = words

        # ── 3. two conflicts in one round ────────────────────────────────────────────────────────────────────────────
        s = build("p-two", [{"id": "t1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "t2", "files": ["src/b.py"], "filesFrom": "splitter"},
                            {"id": "t3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["t1", "t2", "t3"]])
        for x in ("t1", "t2", "t3"):
            cmd(n("p-two", x), f"echo '{x}' >> src/{'abc'[int(x[1]) - 1]}.py; sed -i 's/^line 5$/line 5 by {x}/' src/shared.txt")
        start(s, "t1", "t2", "t3")
        for x in ("t1", "t2", "t3"):
            end(n("p-two", x))
        # the re-runs: t2 puts its change next to t1's; t3 does too, but without t2's (it can't know it yet)
        cmd(n("p-two", "t2", 1), "echo t2 >> src/b.py; sed -i 's/^line 5 by t1$/line 5 by t1 t2/' src/shared.txt")
        cmd(n("p-two", "t3", 1), "echo t3 >> src/c.py; sed -i 's/^line 5 by t1$/line 5 by t1 t3/' src/shared.txt")
        cmd(n("p-two", "t3", 2), "echo t3 >> src/c.py; sed -i 's/^line 5 by t1 t2$/line 5 by t1 t2 t3/' src/shared.txt")
        r = PV.collect("p-two")
        ck([f["step"] for f in r["finished"]] == ["t1"] and sorted(x["step"] for x in r["retried"]) == ["t2", "t3"] and all(x.get("clash") == 1 and x.get("with") == ["t1"] for x in r["retried"]),
           "two conflicts in one round: the first step is kept, and both others run again on top of it, each counted once", r)
        ck(sum(1 for x in s.reports if (x.get("clash") or {}).get("state") == "again") == 2, "two conflicts in one round: each clash has its own line in the log")
        ck("line 5 by t1\n" in read("p-two", "src/shared.txt") and clean("p-two"), "two conflicts in one round: the first step's work is untouched")
        end(n("p-two", "t2", 1)); end(n("p-two", "t3", 1))
        r = PV.collect("p-two")
        ck([f["step"] for f in r["finished"]] == ["t2"] and [x["step"] for x in r["retried"]] == ["t3"] and r["retried"][0].get("clash") == 2 and r["retried"][0].get("with") == ["t2"],
           "two conflicts in one round: the third step's re-run clashes with the second's and runs again once more (its second clash re-run)", r)
        end(n("p-two", "t3", 2))
        r = PV.collect("p-two")
        ck([f["step"] for f in r["finished"]] == ["t3"] and all(step(s, x)["status"] == "done" for x in ("t1", "t2", "t3")), "two conflicts in one round: every step ends done", r)
        ck("line 5 by t1 t2 t3\n" in read("p-two", "src/shared.txt") and all(read("p-two", f"src/{f}.py").endswith(f"t{i}\n") for i, f in enumerate("abc", 1)) and clean("p-two"),
           "two conflicts in one round: the build's branch holds all three steps' work, none overwritten", read("p-two", "src/shared.txt"))
        ck(T.clashes("t3") == 2 and T.clashes("t2") == 1 and T.clashes("t1") == 0 and all(J.stage_of(wt("p-two"), x) == "t1" for x in ("t1", "t2", "t3")),
           "two conflicts in one round: clash re-runs are counted per step, and no step used a normal try for one")
        ck("line 5 by t1 t3" in sh("show", f"{T.clash_ref('t3', 2)}:src/shared.txt", cwd=seed) and "line 5 by t3" in sh("show", f"{T.clash_ref('t3', 1)}:src/shared.txt", cwd=seed),
           "two conflicts in one round: every piece of work that was set aside is kept under its own ref")

        # ── 4. a step that fails while another is being run again ────────────────────────────────────────────────────
        s = build("p-fail", [{"id": "f1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "f2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "f3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["f1", "f2", "f3"]])
        cmd(n("p-fail", "f1"), "sed -i 's/^line 7$/line 7 by f1/' src/shared.txt")
        cmd(n("p-fail", "f2"), "sed -i 's/^line 7$/line 7 by f2/' src/shared.txt")
        cmd(n("p-fail", "f3"), "echo half > src/c.py; exit 1")
        start(s, "f1", "f2", "f3")
        for x in ("f1", "f2", "f3"):
            end(n("p-fail", x))
        cmd(n("p-fail", "f2", 1), "sed -i 's/^line 7 by f1$/line 7 by f1 f2/' src/shared.txt")
        c_before = read("p-fail", "src/c.py")
        r = PV.collect("p-fail")
        by = {x["step"]: x for x in r["retried"]}
        # one failed try is enough (Dec 31 2026, host/subbuild.py): the failed step leaves for a sub build at once, with
        # its unfinished work kept on a branch of its own; it takes no second try here. The clash re-run is not touched
        mv = {x["step"]: x for x in r.get("moved") or []}
        ck([f["step"] for f in r["finished"]] == ["f1"] and by.get("f2", {}).get("clash") == 1 and "f3" not in by and mv.get("f3", {}).get("steps") == ["f3"],
           "a failure during a re-run: the clashing step runs again as a clash re-run, the failed step leaves for a sub build after its one failed try", r)
        ck(T.clashes("f3") == 0 and J.stage_of(wt("p-fail"), "f3") == "t1" and J.stage_of(wt("p-fail"), "f2") == "t1" and T.clashes("f2") == 1
           and n("p-fail", "f3", 0, "t2") not in ((hd / "launches").read_text().split()),
           "a failure during a re-run: the two counts stay apart (no clash re-run for the one that failed, no try used by the one that clashed)")
        kept_on = mv.get("f3", {}).get("branch") or "HEAD"
        ck(not T.step_dir("p-fail", "f3").exists() and sh("show", f"{kept_on}:src/c.py", cwd=seed) == "half" and kept_on != "claude/pv1-p-fail"
           and step(s, "f3")["status"] == "skipped" and "moved to the sub build" in step(s, "f3")["result"],
           "a failure during a re-run: the failed step's unfinished work is kept on a branch of its own, not in the build", [kept_on, step(s, "f3")])
        end(n("p-fail", "f2", 1))
        r = PV.collect("p-fail")
        ck([f["step"] for f in r["finished"]] == ["f2"] and all(step(s, x)["status"] == "done" for x in ("f1", "f2")) and not r.get("moved"), "a failure during a re-run: the re-run ends done", r)
        ck("line 7 by f1 f2\n" in read("p-fail", "src/shared.txt") and read("p-fail", "src/c.py") == c_before != "half\n" and clean("p-fail")
           and step(s, "f2")["result"].startswith("try 1 of"),
           "a failure during a re-run: the work of the steps that stayed is in the build's branch, nothing of the failed one; the re-run used no try",
           [step(s, x)["result"] for x in ("f2", "f3")])

        # a step that fails and leaves while another is being run again: the build's branch keeps the others' work
        s = build("p-dead", [{"id": "d1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "d2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "d3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["d1", "d2", "d3"]])
        cmd(n("p-dead", "d1"), "sed -i 's/^line 7$/line 7 by d1/' src/shared.txt")
        cmd(n("p-dead", "d2"), "sed -i 's/^line 7$/line 7 by d2/' src/shared.txt")
        cmd(n("p-dead", "d3", 0), "exit 1")
        start(s, "d1", "d2", "d3")
        for x in ("d1", "d2", "d3"):
            end(n("p-dead", x))
        cmd(n("p-dead", "d2", 1), "sed -i 's/^line 7 by d1$/line 7 by d1 d2/' src/shared.txt")
        r = PV.collect("p-dead")
        r = {**r, "again": PV.collect("p-dead")}   # a second pass changes nothing: the step that left is not collected, retried or moved again
        ck(step(s, "d3")["status"] == "skipped" and step(s, "d2")["status"] == "running" and step(s, "d1")["status"] == "done"
           and [x["step"] for x in r.get("moved") or []] == ["d3"] and not r["again"].get("moved") and not r["again"]["retried"] and not r["again"]["finished"]
           and not any(x.get("status") == "failed" for x in s.b["steps"]),
           "a step that fails and leaves while another is being run again: only that step leaves, nothing is failed; the re-run goes on", [[step(s, x)["status"] for x in ("d1", "d2", "d3")], r])
        end(n("p-dead", "d2", 1))
        r = PV.collect("p-dead")
        ck(step(s, "d2")["status"] == "done" and "line 7 by d1 d2\n" in read("p-dead", "src/shared.txt") and clean("p-dead") and not T.step_dir("p-dead", "d3").exists(),
           "a step that fails and leaves while another is being run again: the re-run still lands in the build's branch, and nothing of the step that left stays in the build")

        # ── 5. more than CLASH_MAX clashes: the step is failed with the reason, nothing overwritten ─────────────────
        s = build("p-cap2", [{"id": "k1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "k2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["k1", "k2"]])
        cmd(n("p-cap2", "k1"), "sed -i 's/^line 3$/line 3 by k1/' src/shared.txt")
        cmd(n("p-cap2", "k2"), "sed -i 's/^line 3$/line 3 by k2/' src/shared.txt")
        start(s, "k1", "k2")
        end(n("p-cap2", "k1")); end(n("p-cap2", "k2"))
        base = sh("rev-parse", "origin/main", cwd=seed)
        for k in range(1, T.CLASH_MAX + 1):   # every re-run starts over from main and makes its own change again
            cmd(n("p-cap2", "k2", k), f"git reset -q --hard {base}; sed -i 's/^line 3$/line 3 by k2 again {k}/' src/shared.txt; git commit -qam again")
        PV.collect("p-cap2")
        for k in range(1, T.CLASH_MAX + 1):
            end(n("p-cap2", "k2", k))
            r = PV.collect("p-cap2")
        ck(step(s, "k2")["status"] == "failed" and "clashed again after" in step(s, "k2")["result"] and "kept at commit" in step(s, "k2")["result"] and T.clashes("k2") == T.CLASH_MAX,
           "the cap: a step that still clashes after the cap is failed with the reason and where its work is kept", step(s, "k2"))
        ck("line 3 by k1\n" in read("p-cap2", "src/shared.txt") and clean("p-cap2"), "the cap: the first step's work is still exactly what the build's branch holds")

        # ── 6. status and notes files never clash; a plan's own list is still a fence; a lone step works as before ─
        s = build("p-notes", [{"id": "n1", "files": ["src/a.py"]}, {"id": "n2", "files": ["src/b.py"]}], [["n1", "n2"]])
        cmd(n("p-notes", "n1"), "echo 'a = 5' > src/a.py; echo '- thread of n1' >> _claude/THREADS.md; echo '{\"n\":1}' > tracker.json")
        cmd(n("p-notes", "n2"), "echo 'b = 5' > src/b.py; echo '- thread of n2' >> _claude/THREADS.md; echo '{\"n\":2}' > tracker.json")
        start(s, "n1", "n2")
        end(n("p-notes", "n1")); end(n("p-notes", "n2"))
        r = PV.collect("p-notes")
        th = read("p-notes", "_claude/THREADS.md")
        ck(len(r["finished"]) == 2 and not r["retried"] and "- thread of n1" in th and "- thread of n2" in th and clean("p-notes") and T.clashes("n2") == 0,
           "notes: two steps that wrote the same status file do not clash: both lines are kept, nothing runs again", [r, th])
        ck(not step(s, "n1").get("beyond") and not step(s, "n2").get("beyond"), "forecast: a plan's own list is a fence, never a forecast: nothing is kept as beyond it")
        s = build("p-fence", [{"id": "e1", "files": ["src/a.py"]}, {"id": "e2", "files": ["src/b.py"]}], [["e1", "e2"]])
        cmd(n("p-fence", "e1"), "echo 'a = 6' > src/a.py; echo stray > src/stray.py")
        cmd(n("p-fence", "e2"), "echo 'b = 6' > src/b.py")
        start(s, "e1", "e2")
        end(n("p-fence", "e1")); end(n("p-fence", "e2"))
        r = PV.collect("p-fence")
        ck([f["step"] for f in r["finished"]] == ["e2"] and not r["retried"] and [x["step"] for x in r.get("moved") or []] == ["e1"] and "outside its list" in (r["moved"][0].get("why") or "")
           and not (wt("p-fence") / "src/stray.py").exists() and "src/stray.py" in sh("ls-tree", "-r", "--name-only", r["moved"][0]["branch"], cwd=seed).split(),
           "the fence stands: a step with the plan's own list that touched a file outside it is not brought in; it failed once, so it leaves for a sub build with its work kept apart", r)
        s = build("p-lone", [{"id": "l1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "l2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["l1"], ["l2"]])
        cmd(n("p-lone", "l1"), "echo 'a = 7' > src/a.py; echo extra >> src/c.py")
        start(s, "l1")
        launched(n("p-lone", "l1"))
        ck((hd / f"{n('p-lone', 'l1')}.cwd").read_text().strip() == str(wt("p-lone")) and not T.step_dir("p-lone", "l1").exists(),
           "a step that runs alone works in the build's worktree, as before")
        end(n("p-lone", "l1"))
        r = PV.collect("p-lone")
        ck(step(s, "l1")["status"] == "done" and step(s, "l1").get("beyond") == ["src/c.py"], "forecast: a lone step's files beyond its forecast are told too", step(s, "l1"))

        # ── 7. while paused nothing runs again; git trouble holds, it never drops ────────────────────────────────────
        s = build("p-hold", [{"id": "h1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "h2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["h1", "h2"]])
        cmd(n("p-hold", "h1"), "sed -i 's/^line 12$/line 12 by h1/' src/shared.txt")
        cmd(n("p-hold", "h2"), "sed -i 's/^line 12$/line 12 by h2/' src/shared.txt")
        start(s, "h1", "h2")
        end(n("p-hold", "h1")); end(n("p-hold", "h2"))
        s.paused = True
        r = PV.collect("p-hold")
        ck([f["step"] for f in r["finished"]] == ["h1"] and not r["retried"] and [w.get("held") for w in r["waiting"]] == ["paused"] and T.clashes("h2") == 0 and clean("p-hold"),
           "paused: a clash is seen but nothing runs again while the pipeline is paused; nothing is lost", r)
        s.paused = False
        real_start = L.start_step
        L.start_step = lambda plan: (_ for _ in ()).throw(RuntimeError("the launcher is not there"))
        try:
            r = PV.collect("p-hold")
        finally:
            L.start_step = real_start
        ck(not r["retried"] and "could not start" in (r["waiting"][0].get("held") or "") and T.clashes("h2") == 0
           and "line 12 by h2" in (T.step_dir("p-hold", "h2") / "src/shared.txt").read_text() and L.started(wt("p-hold"), "h2") != sh("rev-parse", "HEAD", cwd=wt("p-hold")),
           "a re-run that can't start: everything is put back (no clash counted, the step's work where it was), and the next pass tries again", r)
        cmd(n("p-hold", "h2", 1), "sed -i 's/^line 12 by h1$/line 12 by h1 h2/' src/shared.txt")
        r = PV.collect("p-hold")
        end(n("p-hold", "h2", 1))
        r2 = PV.collect("p-hold")
        ck([x.get("clash") for x in r["retried"]] == [1] and step(s, "h2")["status"] == "done" and "line 12 by h1 h2\n" in read("p-hold", "src/shared.txt"),
           "a re-run that can't start: the next pass runs it, and it lands", [r, r2])

        # ── 8. nothing is left behind ────────────────────────────────────────────────────────────────────────────────
        nm = PV.run_names(now["s"].b)
        ck(n("p-hold", "h2", 1) in nm and J.run_name(n("p-hold", "h2", 2), "t3") in nm and n("p-hold", "h2") in nm, "stop: a build's run names include its runs after a clash", nm[:8])
        long = T.run_base("p-" + "x" * 30, "s-" + "y" * 30, 2)
        ck(len(long) <= L.NAME_MAX and J.run_name(long, "fix").endswith("-c2-fix") and len(J.run_name(long, "fix")) <= L.NAME_MAX,
           "names: the clash mark and a retry stage both survive the launcher's name limit", J.run_name(long, "fix"))
        s = build("p-two", [{"id": "t3", "files": ["src/c.py"], "filesFrom": "splitter"}, {"id": "t9", "files": ["src/b.py"], "filesFrom": "splitter"}], [["t3", "t9"]])
        got = start(s, "t3")
        ck(got["t3"].get("state") == "started" and got["t3"].get("name") == n("p-two", "t3", 0) and T.clashes("t3") == 0,
           "a step sent again starts from a first try: an earlier trip's clash re-runs are not counted against it", got)
        end(n("p-two", "t3"))
        # its step's own worktree is still there (the run ended, nothing collected it): the build's cleanup takes it all
        left_before = [str(p) for p in (data / "worktrees").glob("p-two-step-*")]
        gone = L.cleanup("p-two") + T.clear_build({"id": "p-two", "steps": [{"id": x} for x in ("t1", "t2", "t3", "t9")]}) + L.remove_briefs("p-two")
        ck(left_before and L.leftovers("p-two") == [] and not T.markers({"id": "p-two", "steps": [{"id": x} for x in ("t1", "t2", "t3", "t9")]})
           and not list((data / "briefs").glob("p-two-*")),
           "cleanup: a build's step worktrees, step branches, clash refs and clash notes all go with it", [left_before, L.leftovers("p-two"), gone[:6]])
    finally:
        end_standins(hd)   # every stand-in this run started, passed, failed or cut off
        PV.studio = old_studio
        for k, v in before.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return digest
