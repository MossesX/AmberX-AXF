"""If two steps change the same file anyway, it is caught and nothing is lost (Dec 27 2026).

The same scenarios, with the same expected answers, for both copies of the pipeline: this file is kept word for word
the same in Pipeline v1 (the old console) and in the new console's pipeline, and each copy's test.py runs it against its
own code. Nothing of the other copy is read.

    run(PV, check, tmp)   PV = the pipeline module (launcher, jam, together, run_step, collect), check(ok, name)

A real scratch repo with a bare origin, the real run_step and collect, a stand-in for the headless launcher (it runs the
shell lines the test gives each run, and ends when the test says so) and a Build Studio that keeps what it is told.
Covers: steps side by side each in a worktree of their own; a clean merge in one file (both kept, the quick checks);
a real conflict (Dec 31 2026: the step that finished first is kept, and git cannot join the other, so one short Fable
run joins both changes; the step is never built again, no try is used, nothing of either step is lost, the clash is
counted on its file); two conflicts in one round; a step that fails while another is joined; a join that keeps failing
(after JOIN_MAX put-ins the step is failed with the reason, the build's branch exactly as it was, its work kept); git
trouble and a paused pipeline; the quick checks themselves; what a step changed beyond its forecast; and that nothing
is left behind afterwards. The Fable run is a stand-in (AXF_PIPELINE_JOINER: it keeps both sides of every part git
marked), the clash counts a scratch file (AXF_PIPELINE_CLASHES).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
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
while [ ! -f "$d/go-$name" ]; do sleep 0.05; done
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$d/events.jsonl"
"""
SHARED = "".join(f"line {n}\n" for n in range(1, 21))
# stand-in for the short Fable run that joins one file (AXF_PIPELINE_JOINER): it keeps the prompt it was given, and
# answers with the file as git left it, every part git marked holding the first change's lines, then the other's
JOINER = """import sys
prompt = sys.stdin.read()
open(sys.argv[1], "a").write(prompt + "\\n=====\\n")
at = prompt.rfind("## The file as git left it")
if at < 0:
    sys.exit(1)
body = prompt[at:].split("```\\n", 1)[1].rsplit("\\n```", 1)[0]
out, side, ours, theirs = [], "", [], []
for ln in body.split("\\n"):
    if ln.startswith("<<<<<<<"):
        side, ours, theirs = "ours", [], []
    elif side and ln.startswith("|||||||"):
        side = "base"
    elif side and ln.startswith("======="):
        side = "theirs"
    elif side and ln.startswith(">>>>>>>"):
        out += ours + theirs
        side = ""
    elif side == "ours":
        ours.append(ln)
    elif side == "theirs":
        theirs.append(ln)
    elif not side:
        out.append(ln)
print("\\n".join(out))
"""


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
    joiner, prompts = hd / "joiner.py", hd / "join-prompts.txt"
    joiner.write_text(JOINER)
    join_cmd = f"{sys.executable} {joiner} {prompts}"
    env = {"AXF_PIPELINE_V1_DIR": str(data), "AXF_PIPELINE_REPO": str(seed), "AXF_PIPELINE_HEADLESS": str(stub), "AXF_HEADLESS_DIR": str(hd),
           "AXF_PIPELINE_GH": str(gh), "AXF_PIPELINE_WORKERS": "off", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "AXF_PIPELINE_JOINER": join_cmd,
           "AXF_PIPELINE_CLASHES": str(hd.parent / "clashes.json"), "AXF_PIPELINE_WAKE": ""}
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

    def settle(bid: str, passes: int = 15) -> dict[str, Any]:
        """Passes until no ended step's put-in is still going (it runs in the background; a pass never waits for it
        long): what was finished and re-run in all of them, and what still waits after the last."""
        out: dict[str, Any] = {"finished": [], "retried": [], "waiting": [], "passes": 0}
        for _ in range(passes):
            r = PV.collect(bid)
            out["passes"] += 1
            out["finished"] += r["finished"]
            out["retried"] += r["retried"]
            out["waiting"] = r["waiting"]
            if not any("being put together" in str(w.get("held") or "") for w in r["waiting"]):
                break
            time.sleep(0.3)
        return out

    def launches() -> list[str]:
        f = hd / "launches"
        return f.read_text().split() if f.exists() else []

    def refs(prefix: str) -> str:
        return sh("for-each-ref", "--format=%(refname)", prefix, cwd=seed)

    def lines_of(rev: str, rel: str) -> list[str]:
        return sh("show", f"{rev}:{rel}", cwd=seed).splitlines()

    def is_in(a: str, b: str) -> bool:
        return subprocess.run(["git", "merge-base", "--is-ancestor", a, b], cwd=seed, capture_output=True, timeout=60).returncode == 0

    def asked() -> int:
        return prompts.read_text().count("Two steps of one build") if prompts.exists() else 0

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
        r = settle("p-clean")   # each put-in runs in the background; a pass never waits for one longer than T.GRACE_S
        ck(len(r["finished"]) == 2 and all(f.get("status") == "done" and f.get("ok") for f in r["finished"]) and not r["retried"] and not r["waiting"],
           "clean merge: both steps are done as soon as their put-ins end, nothing runs again, nothing is left waiting", r)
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
        # both rewrite the same line of a file neither named; the SECOND step of the plan finishes first. Git cannot
        # join them, so one short Fable run (the stand-in) joins both changes; the step is never built again
        s = build("p-real", [{"id": "r1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "r2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["r1", "r2"]])
        cmd(n("p-real", "r1"), "echo 'a = 3' > src/a.py; sed -i 's/^line 10$/line 10 by r1/' src/shared.txt")
        cmd(n("p-real", "r2"), "echo 'b = 3' > src/b.py; sed -i 's/^line 10$/line 10 by r2/' src/shared.txt")
        cmd(n("p-real", "r1", 1), "echo 'a = rebuilt' > src/a.py")   # what a re-run would leave, were one made
        start(s, "r1", "r2")
        end(n("p-real", "r2")); time.sleep(1.1); end(n("p-real", "r1"))
        asked_before = asked()
        r = settle("p-real")
        ck([f["step"] for f in r["finished"]][:1] == ["r2"] and r["finished"][0]["status"] == "done", "real conflict: the step that finished first is in and done", r)
        ck([f["step"] for f in r["finished"]] == ["r2", "r1"] and all(f["status"] == "done" for f in r["finished"]) and not r["retried"] and not r["waiting"],
           "real conflict: the other step is joined, not run again: both are done, nothing is re-run, nothing waits", r)
        sh_ = read("p-real", "src/shared.txt")
        ck("line 10 by r2\n" in sh_ and "line 10 by r1\n" in sh_ and read("p-real", "src/a.py") == "a = 3\n" and read("p-real", "src/b.py") == "b = 3\n" and clean("p-real"),
           "real conflict: the build's branch holds both steps' work, no half-made merge, no merge markers", sh_)
        first = lines_of(T.in_ref("r2"), "src/shared.txt")
        ck(first and all(ln in sh_.splitlines() for ln in first) and "<<<<<<<" not in sh_,
           "real conflict: nothing of the step that finished first is lost: every line of its put-in is still there", [first, sh_])
        said = prompts.read_text() if prompts.exists() else ""
        ck(asked() - asked_before == 1 and "src/shared.txt" in said and "do r1" in said and "do r2" in said and "line 10 by r1" in said and "line 10 by r2" in said,
           "real conflict: one short Fable run is asked, with both changes and what each step was for", said[-1500:])
        last = (T.results("r1") or [{}])[-1]
        ck(last.get("ok") and last.get("how") == "fable" and last.get("clashed") == ["src/shared.txt"],
           "real conflict: the put-in says git could not join src/shared.txt and the Fable run did", last)
        ck("clashed with another step's changes to src/shared.txt" in step(s, "r1")["result"] and "joined by a short Fable run" in step(s, "r1")["result"]
           and "not built again" in step(s, "r1")["result"],
           "real conflict: the step's result says in plain words what clashed and how it was joined", step(s, "r1")["result"])
        ck(T.clash_counts("p-real") == {"src/shared.txt": 1} and '"fable"' in (hd.parent / "clashes.json").read_text(),
           "real conflict: the clash is counted on its file, joined by Fable", T.clash_counts("p-real"))
        ck(n("p-real", "r1", 1) not in launches() and launches().count(n("p-real", "r1")) == 1 and T.clashes("r1") == 0 and not refs("refs/pv1-clash/"),
           "real conflict: no step is built again: no run of a re-run's name, no clash ref", launches())
        ck(J.stage_of(wt("p-real"), "r1") == "t1" and step(s, "r1")["result"].startswith("try 1 of"),
           "real conflict: no normal try is used for it: the step is done on its first try", step(s, "r1")["result"])
        ck(not refs("refs/pv1-kept/r1") and not refs("refs/pv1-kept/r2"),
           "real conflict: once it is in, no copy of its work is held aside any more")
        ck(not T.step_dir("p-real", "r1").exists() and not T.step_dir("p-real", "r2").exists() and sh("branch", "--list", "claude/pv1-p-real-step-*", cwd=seed) == "",
           "real conflict: both steps' own worktrees and branches are gone once they are in")
        ck(sorted(step(s, "r1")["files"]) == ["src/a.py", "src/shared.txt"], "real conflict: the step's files are what it really changed", step(s, "r1")["files"])
        ck(step(s, "r1").get("beyond") == ["src/shared.txt"], "real conflict: the file it changed beyond its forecast is told to Build Studio", step(s, "r1").get("beyond"))
        r = PV.collect("p-real")
        ck(not r["finished"] and not r["retried"] and not r["waiting"], "real conflict: the next pass has nothing left of either step: its slot is let go, nothing starts twice", r)
        tip = sh("rev-parse", T.build_branch("p-real"), cwd=seed)
        ck(is_in(T.in_ref("r2"), tip) and sh("rev-parse", T.in_ref("r1"), cwd=seed) == tip,
           "real conflict: the joined commit is the build's branch, on top of the first step's put-in")
        ck("Put in step r1" in sh("log", "-1", "--format=%B", tip, cwd=seed), "real conflict: the join commit names the step it put in", sh("log", "-1", "--format=%B", tip, cwd=seed))
        ck(not any((x.get("clash") or {}).get("state") == "again" for x in s.reports) and not any("runs again" in str(x.get("note") or "") for x in s.reports),
           "real conflict: no report tells of a step that runs again", [x.get("note") for x in s.reports])
        digest["real"] = step(s, "r1")["result"]

        # ── 3. two conflicts in one round ────────────────────────────────────────────────────────────────────────────
        s = build("p-two", [{"id": "t1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "t2", "files": ["src/b.py"], "filesFrom": "splitter"},
                            {"id": "t3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["t1", "t2", "t3"]])
        for x in ("t1", "t2", "t3"):
            cmd(n("p-two", x), f"echo '{x}' >> src/{'abc'[int(x[1]) - 1]}.py; sed -i 's/^line 5$/line 5 by {x}/' src/shared.txt")
            cmd(n("p-two", x, 1), "echo rebuilt >> src/shared.txt")   # what a re-run would leave, were one made
        start(s, "t1", "t2", "t3")
        for x in ("t1", "t2", "t3"):
            end(n("p-two", x))
            time.sleep(1.1)   # the order the runs ended in is read to the second
        r = settle("p-two")
        ck([f["step"] for f in r["finished"]] == ["t1", "t2", "t3"] and all(f["status"] == "done" for f in r["finished"]) and not r["retried"],
           "two conflicts in one round: the first step is kept, and both others are joined on top of it, one after another; none runs again", r)
        sp = read("p-two", "src/shared.txt").splitlines()
        ck(all(sp.count(f"line 5 by {x}") == 1 for x in ("t1", "t2", "t3")) and all(read("p-two", f"src/{f}.py").endswith(f"t{i}\n") for i, f in enumerate("abc", 1)) and clean("p-two"),
           "two conflicts in one round: the build's branch holds all three steps' work, none overwritten", sp)
        ck([(T.results(x) or [{}])[-1].get("how") for x in ("t1", "t2", "t3")] == ["git", "fable", "fable"],
           "two conflicts in one round: the first went in by git, each of the others was joined by its own short Fable run", [T.results(x) for x in ("t2", "t3")])
        ck(T.clash_counts("p-two") == {"src/shared.txt": 2}, "two conflicts in one round: each clash is counted on the file", T.clash_counts("p-two"))
        ck(not any(n("p-two", x, 1) in launches() for x in ("t1", "t2", "t3")) and all(T.clashes(x) == 0 for x in ("t1", "t2", "t3")),
           "two conflicts in one round: no step is built again", launches())
        ck(all(J.stage_of(wt("p-two"), x) == "t1" for x in ("t1", "t2", "t3")), "two conflicts in one round: no step used a normal try for a clash")
        ck(not refs("refs/pv1-clash/") and not refs("refs/pv1-kept/"), "two conflicts in one round: nothing is left set aside: every piece of work is in")
        ck(lines_of(T.in_ref("t1"), "src/shared.txt").count("line 5 by t1") == 1 and "line 5 by t1" in sp, "two conflicts in one round: the first step's work is untouched")
        ck(is_in(T.in_ref("t1"), T.in_ref("t2")) and is_in(T.in_ref("t2"), T.in_ref("t3")),
           "two conflicts in one round: each put-in is made on top of the one before it, none in parallel")

        # ── 4. a step that fails while another is joined ─────────────────────────────────────────────────────────────
        s = build("p-fail", [{"id": "f1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "f2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "f3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["f1", "f2", "f3"]])
        cmd(n("p-fail", "f1"), "sed -i 's/^line 7$/line 7 by f1/' src/shared.txt")
        cmd(n("p-fail", "f2"), "sed -i 's/^line 7$/line 7 by f2/' src/shared.txt")
        cmd(n("p-fail", "f3"), "echo half > src/c.py; exit 1")
        start(s, "f1", "f2", "f3")
        for x in ("f1", "f2", "f3"):
            end(n("p-fail", x))
            time.sleep(1.1)
        cmd(n("p-fail", "f3", 0, "t2"), "echo 'c = 9' > src/c.py")
        r = settle("p-fail")
        by = {x["step"]: x for x in r["retried"]}
        ck([f["step"] for f in r["finished"]] == ["f1", "f2"] and list(by) == ["f3"] and "clash" not in by["f3"] and by["f3"].get("next") == "t2",
           "a failure while another is joined: the clashing step is joined and done, the failed step takes its normal second try", r)
        ck(T.clashes("f3") == 0 and J.stage_of(wt("p-fail"), "f3") == "t2" and J.stage_of(wt("p-fail"), "f2") == "t1" and T.clash_counts("p-fail") == {"src/shared.txt": 1},
           "a failure while another is joined: the two stay apart (one a try, the other a clash joined and counted on its file)")
        ck(launched(n("p-fail", "f3", 0, "t2")) and (hd / f"{n('p-fail', 'f3', 0, 't2')}.cwd").read_text().strip() == str(T.step_dir("p-fail", "f3")),
           "a failure while another is joined: the failed step's next try runs in its own worktree, with what its first try left")
        end(n("p-fail", "f3", 0, "t2"))
        r = settle("p-fail")
        ck([f["step"] for f in r["finished"]] == ["f3"] and all(step(s, x)["status"] == "done" for x in ("f1", "f2", "f3")), "a failure while another is joined: all end done", r)
        sp = read("p-fail", "src/shared.txt")
        ck("line 7 by f1\n" in sp and "line 7 by f2\n" in sp and read("p-fail", "src/c.py") == "c = 9\n" and clean("p-fail")
           and step(s, "f3")["result"].startswith("try 2 of") and step(s, "f2")["result"].startswith("try 1 of"),
           "a failure while another is joined: all the work is in the build's branch; the results say try 2 for the one, try 1 for the other",
           [sp, [step(s, x)["result"] for x in ("f2", "f3")]])

        # a step that fails for good while the others are joined: the build's branch keeps the others' work
        s = build("p-dead", [{"id": "d1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "d2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "d3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["d1", "d2", "d3"]])
        cmd(n("p-dead", "d1"), "sed -i 's/^line 7$/line 7 by d1/' src/shared.txt")
        cmd(n("p-dead", "d2"), "sed -i 's/^line 7$/line 7 by d2/' src/shared.txt")
        for stage in ("", "t2", "t3", "fix", "t4"):
            cmd(n("p-dead", "d3", 0, stage), "exit 1")
        start(s, "d1", "d2", "d3")
        for x in ("d1", "d2", "d3"):
            end(n("p-dead", x))
            time.sleep(1.1)
        settle("p-dead")
        for stage in ("t2", "t3", "fix", "t4"):
            end(n("p-dead", "d3", 0, stage))
            r = settle("p-dead")
        ck(step(s, "d3")["status"] == "failed" and step(s, "d2")["status"] == "done" and step(s, "d1")["status"] == "done",
           "a step that fails for good while the others are joined: only that step is failed", [step(s, x)["status"] for x in ("d1", "d2", "d3")])
        sp = read("p-dead", "src/shared.txt")
        ck("line 7 by d1\n" in sp and "line 7 by d2\n" in sp and clean("p-dead") and T.step_dir("p-dead", "d3").is_dir(),
           "a step that fails for good while the others are joined: their work is in the build's branch, and the failed step's worktree stays for a look", sp)

        # ── 5. a join that keeps failing: after JOIN_MAX put-ins the step is failed with the reason, nothing overwritten
        s = build("p-cap2", [{"id": "k1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "k2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["k1", "k2"]])
        cmd(n("p-cap2", "k1"), "sed -i 's/^line 3$/line 3 by k1/' src/shared.txt")
        cmd(n("p-cap2", "k2"), "sed -i 's/^line 3$/line 3 by k2/' src/shared.txt")
        for k in range(1, T.CLASH_MAX + 1):
            cmd(n("p-cap2", "k2", k), "echo rebuilt >> src/shared.txt")   # what a re-run would leave, were one made
        start(s, "k1", "k2")
        end(n("p-cap2", "k1")); time.sleep(1.1); end(n("p-cap2", "k2"))
        os.environ["AXF_PIPELINE_JOINER"] = "exit 1"   # the Fable run gives no joined file, every time
        try:
            for _ in range(T.JOIN_MAX * 4):
                if step(s, "k2")["status"] != "running":
                    break
                settle("p-cap2")
            kept_tip = sh("rev-parse", T.in_ref("k1"), cwd=seed)
        finally:
            os.environ["AXF_PIPELINE_JOINER"] = join_cmd
        tries = [x for x in T.results("k2") if x.get("try")]
        ck(step(s, "k2")["status"] == "failed" and "could not be put together" in step(s, "k2")["result"] and "kept at commit" in step(s, "k2")["result"]
           and "not built again" in step(s, "k2")["result"] and len(tries) == T.JOIN_MAX,
           "a join that keeps failing: after JOIN_MAX put-ins the step is failed with the reason and where its work is kept", [step(s, "k2"), len(tries)])
        ck(sh("rev-parse", T.build_branch("p-cap2"), cwd=seed) == kept_tip and "line 3 by k1\n" in read("p-cap2", "src/shared.txt") and "by k2" not in read("p-cap2", "src/shared.txt") and clean("p-cap2"),
           "a join that keeps failing: the build's branch is exactly as it was, the first step's work and nothing half-joined")
        ck(refs("refs/pv1-kept/k2") and "line 3 by k2" in lines_of(T.kept_ref("k2"), "src/shared.txt"),
           "a join that keeps failing: nothing of the step is lost: its work is kept under its own ref")
        ck(not any(n("p-cap2", "k2", k) in launches() for k in range(1, T.CLASH_MAX + 1)) and T.clashes("k2") == 0 and J.stage_of(wt("p-cap2"), "k2") == "t1",
           "a join that keeps failing: the step is never built again, and no try is used for it", launches())
        ck(T.clash_counts("p-cap2") == {"src/shared.txt": 1} and '"failed"' in (hd.parent / "clashes.json").read_text(),
           "a join that keeps failing: the file is counted once as a clash that could not be joined, however often it was tried", T.clash_counts("p-cap2"))

        # ── 6. status and notes files never clash; a plan's own list is still a fence; a lone step works as before ─
        s = build("p-notes", [{"id": "n1", "files": ["src/a.py"]}, {"id": "n2", "files": ["src/b.py"]}], [["n1", "n2"]])
        cmd(n("p-notes", "n1"), "echo 'a = 5' > src/a.py; echo '- thread of n1' >> _claude/THREADS.md; echo '{\"n\":1}' > tracker.json")
        cmd(n("p-notes", "n2"), "echo 'b = 5' > src/b.py; echo '- thread of n2' >> _claude/THREADS.md; echo '{\"n\":2}' > tracker.json")
        start(s, "n1", "n2")
        end(n("p-notes", "n1")); end(n("p-notes", "n2"))
        r = settle("p-notes")
        th = read("p-notes", "_claude/THREADS.md")
        ck(len(r["finished"]) == 2 and not r["retried"] and "- thread of n1" in th and "- thread of n2" in th and clean("p-notes") and T.clashes("n2") == 0,
           "notes: two steps that wrote the same status file do not clash: both lines are kept, nothing runs again", [r, th])
        ck(not step(s, "n1").get("beyond") and not step(s, "n2").get("beyond"), "forecast: a plan's own list is a fence, never a forecast: nothing is kept as beyond it")
        s = build("p-fence", [{"id": "e1", "files": ["src/a.py"]}, {"id": "e2", "files": ["src/b.py"]}], [["e1", "e2"]])
        cmd(n("p-fence", "e1"), "echo 'a = 6' > src/a.py; echo stray > src/stray.py")
        cmd(n("p-fence", "e2"), "echo 'b = 6' > src/b.py")
        start(s, "e1", "e2")
        end(n("p-fence", "e1")); end(n("p-fence", "e2"))
        r = settle("p-fence")
        ck([f["step"] for f in r["finished"]] == ["e2"] and [x["step"] for x in r["retried"]] == ["e1"] and "outside its list" in (r["retried"][0].get("why") or "")
           and not (wt("p-fence") / "src/stray.py").exists(),
           "the fence stands: a step with the plan's own list that touched a file outside it is not brought in; it takes its normal retry", r)
        s = build("p-lone", [{"id": "l1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "l2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["l1"], ["l2"]])
        cmd(n("p-lone", "l1"), "echo 'a = 7' > src/a.py; echo extra >> src/c.py")
        start(s, "l1")
        launched(n("p-lone", "l1"))
        ck((hd / f"{n('p-lone', 'l1')}.cwd").read_text().strip() == str(wt("p-lone")) and not T.step_dir("p-lone", "l1").exists(),
           "a step that runs alone works in the build's worktree, as before")
        end(n("p-lone", "l1"))
        r = PV.collect("p-lone")
        ck(step(s, "l1")["status"] == "done" and step(s, "l1").get("beyond") == ["src/c.py"], "forecast: a lone step's files beyond its forecast are told too", step(s, "l1"))

        # ── 7. git trouble holds, it never drops; while paused nothing is started or built again ──────────────────────
        s = build("p-hold", [{"id": "h1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "h2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["h1", "h2"]])
        cmd(n("p-hold", "h1"), "sed -i 's/^line 12$/line 12 by h1/' src/shared.txt")
        cmd(n("p-hold", "h2"), "sed -i 's/^line 12$/line 12 by h2/' src/shared.txt")
        start(s, "h1", "h2")
        end(n("p-hold", "h1")); time.sleep(1.1); end(n("p-hold", "h2"))
        was = sh("rev-parse", T.build_branch("p-hold"), cwd=seed)
        real_bring = T.bring
        T.bring = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("git is busy"))
        try:
            r = PV.collect("p-hold")
        finally:
            T.bring = real_bring
        ck(not r["finished"] and not r["retried"] and sorted(w["step"] for w in r["waiting"]) == ["h1", "h2"] and all("git is busy" in (w.get("held") or "") for w in r["waiting"])
           and sh("rev-parse", T.build_branch("p-hold"), cwd=seed) == was and "line 12 by h2" in (T.step_dir("p-hold", "h2") / "src/shared.txt").read_text()
           and all(step(s, x)["status"] == "running" for x in ("h1", "h2")),
           "git trouble: both steps wait with the reason, the build's branch is untouched, each step's work stays where it was", r)
        s.paused = True
        n_launched = len(launches())
        r = settle("p-hold")
        sp = read("p-hold", "src/shared.txt")
        ck([f["step"] for f in r["finished"]] == ["h1", "h2"] and all(step(s, x)["status"] == "done" for x in ("h1", "h2")) and "line 12 by h1\n" in sp and "line 12 by h2\n" in sp and clean("p-hold"),
           "paused: steps that had ended are still put together on the next pass, nothing is lost", [r, sp])
        r = PV.collect("p-hold")
        ck(len(launches()) == n_launched and not r["retried"] and not r["finished"] and n("p-hold", "h2", 1) not in launches() and T.clashes("h2") == 0,
           "paused: nothing is started or built again", [r, launches()[n_launched:]])
        s.paused = False

        # ── 8. nothing is left behind ────────────────────────────────────────────────────────────────────────────────
        nm = PV.run_names(now["s"].b)
        ck(n("p-hold", "h2", 1) in nm and J.run_name(n("p-hold", "h2", 2), "t3") in nm and n("p-hold", "h2") in nm, "stop: a build's run names include its runs after a clash", nm[:8])
        long = T.run_base("p-" + "x" * 30, "s-" + "y" * 30, 2)
        ck(len(long) <= L.NAME_MAX and J.run_name(long, "fix").endswith("-c2-fix") and len(J.run_name(long, "fix")) <= L.NAME_MAX,
           "names: the clash mark and a retry stage both survive the launcher's name limit", J.run_name(long, "fix"))
        left_before = [str(p) for p in (data / "worktrees").glob("p-dead-step-*")]
        gone = L.cleanup("p-dead") + T.clear_build({"id": "p-dead", "steps": [{"id": x} for x in ("d1", "d2", "d3")]}) + L.remove_briefs("p-dead")
        ck(left_before and L.leftovers("p-dead") == [] and not T.markers({"id": "p-dead", "steps": [{"id": x} for x in ("d1", "d2", "d3")]})
           and not list((data / "briefs").glob("p-dead-*")),
           "cleanup: a build's step worktrees, step branches, clash refs and clash notes all go with it", [left_before, L.leftovers("p-dead"), gone[:6]])
        s = build("p-two", [{"id": "t3", "files": ["src/c.py"], "filesFrom": "splitter"}, {"id": "t9", "files": ["src/b.py"], "filesFrom": "splitter"}], [["t3", "t9"]])
        got = start(s, "t3")
        ck(got["t3"].get("state") == "started" and got["t3"].get("name") == n("p-two", "t3", 0) and T.clashes("t3") == 0,
           "a step sent again starts from a first try: an earlier trip's clash re-runs are not counted against it", got)
        end(n("p-two", "t3"))
    finally:
        PV.studio = old_studio
        for k, v in before.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return digest
