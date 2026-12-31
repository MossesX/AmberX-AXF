"""If two steps change the same file anyway, it is caught and nothing is lost (Dec 27 2026).

Written for both copies of the pipeline (Pipeline v1 in the old console and the new console's pipeline) until Dec 31
2026; since then a clash is joined, never built again (plan p-a22af5e9, step 3), and this copy says so. The old
console's copy is left as it was (rule 24). Nothing of the other copy is read.

    run(PV, check, tmp)   PV = the pipeline module (launcher, jam, together, run_step, collect), check(ok, name)

A real scratch repo with a bare origin, the real run_step and collect, a stand-in for the headless launcher (it runs the
shell lines the test gives each run, and ends when the test says so) and a Build Studio that keeps what it is told.
A stand-in for the short Fable run that joins a file git cannot (AXF_PIPELINE_JOINER: it keeps every ask and answers
from the files the test writes, in order) and a scratch clashes.json (AXF_PIPELINE_CLASHES).
Covers: steps side by side each in a worktree of their own; a clean merge in one file (both kept, the quick checks);
a real conflict (the step that finished first is in; the other is joined to it by the Fable run, with both changes and
what each step was for, and is not built again; it waits for its join, which runs in the background); two conflicts in
one round; a step that fails while another is being joined; a join that fails (the build's branch is exactly as it
was, the step's work kept, the reason said, never a re-run); git trouble (it holds and lands later, no try used); the
quick checks themselves; what a step changed beyond its forecast; and that nothing is left behind afterwards.
"""
from __future__ import annotations

import os
import shutil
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
while [ ! -f "$d/go-$name" ]; do sleep 0.05; done
printf '{"event":"session-end","name":"%s","exit":%s,"at":"%s"}\\n' "$name" "$ex" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$d/events.jsonl"
"""
SHARED = "".join(f"line {n}\n" for n in range(1, 21))
# stand-in for the short Fable run that joins one file (together.JOINER): keeps the ask, waits while the test holds
# it, then answers with the oldest join-out-* file the test wrote (and takes it away); none = it could not join
JOINER = """d="$AXF_HEADLESS_DIR"; { cat; echo; echo '<<end of ask>>'; } >> "$d/join-asks"
while [ -f "$d/join-hold" ]; do sleep 0.05; done
f="$(ls "$d"/join-out-* 2>/dev/null | sort | head -1)"; [ -n "$f" ] || exit 1
cat "$f"; rm -f "$f"
"""


def joined(*changes: tuple[int, str]) -> str:
    """SHARED with these lines changed: what the joiner is told to answer."""
    ls = SHARED.splitlines()
    for n, text in changes:
        ls[n - 1] = text
    return "".join(x + "\n" for x in ls)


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
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "AXF_PIPELINE_JOINER": JOINER, "AXF_PIPELINE_CLASHES": str(hd / "clashes.json")}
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

    def answer(*texts: str) -> None:
        """What the joiner answers to its next asks, in order."""
        have = len(list(hd.glob("join-out-*")))
        for i, t in enumerate(texts, have + 1):
            (hd / f"join-out-{i:03d}").write_text(t)

    def asks() -> list[str]:
        f = hd / "join-asks"
        return [a for a in f.read_text().split("<<end of ask>>") if a.strip()] if f.exists() else []

    def until(bid: str, done: Callable[[dict[str, Any]], bool], passes: int = 80) -> dict[str, Any]:
        """Passes until `done` holds (a put-in runs in the background): every step finished or run again on the way,
        and the last pass's waiting list."""
        acc: dict[str, Any] = {"finished": [], "retried": [], "waiting": []}
        for _ in range(passes):
            r = PV.collect(bid)
            acc["finished"] += r["finished"]; acc["retried"] += r["retried"]; acc["waiting"] = r["waiting"]
            if done(acc):
                break
            time.sleep(0.2)
        return acc

    def runs(bid: str, sid: str) -> list[str]:
        """Every run launched for a step (its first try, retries, and any run after a clash)."""
        f = hd / "launches"
        base = n(bid, sid)
        return [x for x in (f.read_text().split() if f.exists() else []) if x == base or x.startswith(base + "-")]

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
        # both rewrite the same line of a file neither named; the SECOND step of the plan finishes first. Git cannot
        # join them, so the short Fable run does (the stand-in answers with both lines); the step is not built again
        s = build("p-real", [{"id": "r1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "r2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["r1", "r2"]])
        cmd(n("p-real", "r1"), "echo 'a = 3' > src/a.py; sed -i 's/^line 10$/line 10 by r1/' src/shared.txt")
        cmd(n("p-real", "r2"), "echo 'b = 3' > src/b.py; sed -i 's/^line 10$/line 10 by r2/' src/shared.txt")
        start(s, "r1", "r2")
        end(n("p-real", "r2")); time.sleep(1.1); end(n("p-real", "r1"))
        answer(joined((10, "line 10 by r2 and r1")))
        (hd / "join-hold").write_text("")   # the Fable run takes its time: the pass goes on without it
        r = until("p-real", lambda a: bool(a["finished"]) and any(w["step"] == "r1" for w in a["waiting"]), 40)
        ck([f["step"] for f in r["finished"]] == ["r2"] and r["finished"][0]["status"] == "done", "real conflict: the step that finished first is in and done", r)
        ck(not r["retried"] and [w["step"] for w in r["waiting"]] == ["r1"] and step(s, "r1")["status"] == "running" and T.putting("p-real", "r1"),
           "real conflict: the other step waits for its join, which goes on in the background; nothing runs again", r)
        ck("line 10 by r2" in read("p-real", "src/shared.txt") and "by r1" not in read("p-real", "src/shared.txt") and read("p-real", "src/b.py") == "b = 3\n"
           and read("p-real", "src/a.py") == "a = 1\n" and clean("p-real"),
           "real conflict: while the join goes on, the build's branch holds the first step's work exactly, no half-made merge, nothing of the other step")
        ck(runs("p-real", "r1") == [n("p-real", "r1")] and not (hd / f"{n('p-real', 'r1', 1)}.brief").exists(),
           "real conflict: no run is started for the step that clashed: it is not built again, and has no run after a clash", runs("p-real", "r1"))
        (hd / "join-hold").unlink()
        r = until("p-real", lambda a: any(f["step"] == "r1" for f in a["finished"]))
        ck([f["step"] for f in r["finished"]] == ["r1"] and r["finished"][0]["status"] == "done" and step(s, "r1")["status"] == "done" and not r["retried"],
           "real conflict: once joined, the step is done", r)
        ck("line 10 by r2 and r1" in read("p-real", "src/shared.txt") and read("p-real", "src/a.py") == "a = 3\n" and read("p-real", "src/b.py") == "b = 3\n" and clean("p-real"),
           "real conflict: the build's branch holds both steps' work, joined in the one line", read("p-real", "src/shared.txt"))
        ck(sh("show", f"{T.in_ref('r2')}:src/shared.txt", cwd=seed).count("line 10 by r2") == 1 and sh("merge-base", "--is-ancestor", T.in_ref("r2"), T.build_branch("p-real"), cwd=seed) == "",
           "real conflict: nothing of the first step is lost: its join commit is in the build's branch")
        msg = sh("log", "-1", "--format=%B", T.in_ref("r1"), cwd=seed)
        ck("Pv1-Step:" in msg and "r1" in msg and sh("merge-base", "--is-ancestor", T.in_ref("r1"), T.build_branch("p-real"), cwd=seed) == "",
           "real conflict: the join is one commit on the build's branch that names the step it came from", msg)
        ask = asks()
        ck(len(ask) == 1 and "src/shared.txt" in ask[0] and "line 10 by r1" in ask[0] and "line 10 by r2" in ask[0] and "do r1" in ask[0] and "do r2" in ask[0],
           "real conflict: the Fable run is asked once, for the file that clashed, with both changes and what each step was for", ask)
        last = T.results("r1")[-1] if T.results("r1") else {}
        ck(last.get("ok") and last.get("how") == "fable" and last.get("clashed") == ["src/shared.txt"] and not last.get("try"),
           "real conflict: how it went is kept: joined by the Fable run, in src/shared.txt, no failed put-in", last)
        ck(T.clash_counts("p-real").get("src/shared.txt", 0) >= 1 and (hd / "clashes.json").exists(),
           "real conflict: the clash is counted on its file (in the scratch clashes file, never the host's)", T.clash_counts("p-real"))
        ck(runs("p-real", "r1") == [n("p-real", "r1")] and runs("p-real", "r2") == [n("p-real", "r2")] and J.stage_of(wt("p-real"), "r1") == "t1" and T.clashes("r1") == 0,
           "real conflict: no step is built again: one run each, still on the first try, no run after a clash", [runs("p-real", "r1"), runs("p-real", "r2")])
        ck(step(s, "r1")["result"].startswith("try 1 of") and "src/shared.txt" in step(s, "r1")["result"],
           "real conflict: the done step's result says try 1 and the file it was joined in", step(s, "r1")["result"])
        ck(sorted(step(s, "r1")["files"]) == ["src/a.py", "src/shared.txt"] and step(s, "r1").get("beyond") == ["src/shared.txt"],
           "real conflict: the step's files are what it really changed; the file beyond its forecast is told", step(s, "r1"))
        ck(not T.step_dir("p-real", "r1").exists() and not T.step_dir("p-real", "r2").exists() and not T.putting("p-real", "r1")
           and sh("branch", "--list", "claude/pv1-p-real-step-*", cwd=seed) == "",
           "real conflict: the join is over and both steps' own worktrees and branches are gone (their slots are free)")
        pr = T.parts_ready(s.b)
        ck(pr["all"] and sorted(pr["steps"]) == ["r1", "r2"] and pr["head"] == sh("rev-parse", T.build_branch("p-real"), cwd=seed),
           "real conflict: both steps are in the build's branch, ready to be pushed for checks", pr)
        before_runs = (hd / "launches").read_text()
        r = PV.collect("p-real")
        ck(not r["finished"] and not r["retried"] and not r["waiting"] and (hd / "launches").read_text() == before_runs,
           "real conflict: the next pass starts nothing and brings nothing in twice", r)
        digest["real"] = ask[0][:400] if ask else ""

        # ── 3. two conflicts in one round ────────────────────────────────────────────────────────────────────────────
        # three steps rewrite the same line; the first to be put in goes in by git, the other two are each joined to
        # what is in by then, one after another (one put-in at a time per build), and none is built again
        s = build("p-two", [{"id": "t1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "t2", "files": ["src/b.py"], "filesFrom": "splitter"},
                            {"id": "t3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["t1", "t2", "t3"]])
        for x in ("t1", "t2", "t3"):
            cmd(n("p-two", x), f"echo '{x}' >> src/{'abc'[int(x[1]) - 1]}.py; sed -i 's/^line 5$/line 5 by {x}/' src/shared.txt")
        start(s, "t1", "t2", "t3")
        for x in ("t1", "t2", "t3"):
            end(n("p-two", x)); time.sleep(1.1)
        asked0 = len(asks())
        answer(joined((5, "line 5 by t1 t2")), joined((5, "line 5 by t1 t2 t3")))
        r = until("p-two", lambda a: len(a["finished"]) == 3)
        ck([f["step"] for f in r["finished"]] == ["t1", "t2", "t3"] and not r["retried"] and all(step(s, x)["status"] == "done" for x in ("t1", "t2", "t3")),
           "two conflicts in one round: the first step is in, and both others are joined in after it, in the order they ended; every step ends done", r)
        ck(all(runs("p-two", x) == [n("p-two", x)] for x in ("t1", "t2", "t3")) and all(T.clashes(x) == 0 and J.stage_of(wt("p-two"), x) == "t1" for x in ("t1", "t2", "t3")),
           "two conflicts in one round: no step is built again and none used a try for it", [runs("p-two", x) for x in ("t1", "t2", "t3")])
        two = asks()[asked0:]
        ck(len(two) == 2 and all("src/shared.txt" in a for a in two) and "line 5 by t2" in two[0] and "line 5 by t1 t2" in two[1] and "line 5 by t3" in two[1],
           "two conflicts in one round: each clash is its own join, and the second is joined to what the first made", two)
        ck("line 5 by t1 t2 t3\n" in read("p-two", "src/shared.txt") and all(read("p-two", f"src/{f}.py").endswith(f"t{i}\n") for i, f in enumerate("abc", 1)) and clean("p-two"),
           "two conflicts in one round: the build's branch holds all three steps' work, none overwritten", read("p-two", "src/shared.txt"))
        ck(sh("show", f"{T.in_ref('t1')}:src/shared.txt", cwd=seed).count("line 5 by t1\n") == 1 and sh("merge-base", "--is-ancestor", T.in_ref("t1"), T.build_branch("p-two"), cwd=seed) == "",
           "two conflicts in one round: the first step's work is untouched under the joins")
        ck([T.results(x)[-1].get("how") for x in ("t2", "t3")] == ["fable", "fable"] and all(not r_.get("try") for x in ("t2", "t3") for r_ in T.results(x)),
           "two conflicts in one round: both were joined by the Fable run, at the first put-in each", [T.results(x) for x in ("t2", "t3")])
        ck(T.clash_counts("p-two").get("src/shared.txt", 0) >= 2, "two conflicts in one round: each clash is counted on the file", T.clash_counts("p-two"))
        ck(sorted(T.parts_ready(s.b)["steps"]) == ["t1", "t2", "t3"] and all(sh("merge-base", "--is-ancestor", T.in_ref(x), T.build_branch("p-two"), cwd=seed) == "" for x in ("t1", "t2", "t3")),
           "two conflicts in one round: every piece of work is kept in the build's branch, under its own join commit")

        # ── 4. a step that fails while another is being joined ───────────────────────────────────────────────────────
        s = build("p-fail", [{"id": "f1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "f2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "f3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["f1", "f2", "f3"]])
        cmd(n("p-fail", "f1"), "sed -i 's/^line 7$/line 7 by f1/' src/shared.txt")
        cmd(n("p-fail", "f2"), "sed -i 's/^line 7$/line 7 by f2/' src/shared.txt")
        cmd(n("p-fail", "f3"), "echo half > src/c.py; exit 1")
        start(s, "f1", "f2", "f3")
        for x in ("f1", "f2", "f3"):
            end(n("p-fail", x))
        cmd(n("p-fail", "f3", 0, "t2"), "echo 'c = 9' > src/c.py")
        answer(joined((7, "line 7 by f1 f2")))
        (hd / "join-hold").write_text("")   # f2's join is still going while f3 takes its second try
        r = until("p-fail", lambda a: any(x["step"] == "f3" for x in a["retried"]) and any(w["step"] == "f2" for w in a["waiting"]), 40)
        by = {x["step"]: x for x in r["retried"]}
        ck([f["step"] for f in r["finished"]] == ["f1"] and "f2" not in by and [w["step"] for w in r["waiting"]] == ["f2"] and "clash" not in by.get("f3", {}) and by.get("f3", {}).get("next") == "t2",
           "a failure during a join: the clashing step waits for its join (it is not run again), the failed step takes its normal second try", r)
        ck(T.clashes("f3") == 0 and J.stage_of(wt("p-fail"), "f3") == "t2" and J.stage_of(wt("p-fail"), "f2") == "t1" and T.clashes("f2") == 0 and runs("p-fail", "f2") == [n("p-fail", "f2")],
           "a failure during a join: the two stay apart (one a try, the other a join that uses no try and no run)")
        ck(launched(n("p-fail", "f3", 0, "t2")) and (hd / f"{n('p-fail', 'f3', 0, 't2')}.cwd").read_text().strip() == str(T.step_dir("p-fail", "f3")),
           "a failure during a join: the failed step's next try runs in its own worktree, with what its first try left")
        end(n("p-fail", "f3", 0, "t2")); (hd / "join-hold").unlink()
        r = until("p-fail", lambda a: sorted(f["step"] for f in a["finished"]) == ["f2", "f3"])
        ck(sorted(f["step"] for f in r["finished"]) == ["f2", "f3"] and all(step(s, x)["status"] == "done" for x in ("f1", "f2", "f3")), "a failure during a join: both end done", r)
        ck("line 7 by f1 f2\n" in read("p-fail", "src/shared.txt") and read("p-fail", "src/c.py") == "c = 9\n" and clean("p-fail")
           and step(s, "f3")["result"].startswith("try 2 of") and step(s, "f2")["result"].startswith("try 1 of"),
           "a failure during a join: all the work is in the build's branch; the results say try 2 for the one, try 1 (joined) for the other",
           [step(s, x)["result"] for x in ("f2", "f3")])

        # a step that fails for good while another is being joined: the build's branch keeps the others' work
        s = build("p-dead", [{"id": "d1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "d2", "files": ["src/b.py"], "filesFrom": "splitter"},
                             {"id": "d3", "files": ["src/c.py"], "filesFrom": "splitter"}], [["d1", "d2", "d3"]])
        cmd(n("p-dead", "d1"), "sed -i 's/^line 7$/line 7 by d1/' src/shared.txt")
        cmd(n("p-dead", "d2"), "sed -i 's/^line 7$/line 7 by d2/' src/shared.txt")
        for stage in ("", "t2", "t3", "fix", "t4"):
            cmd(n("p-dead", "d3", 0, stage), "exit 1")
        start(s, "d1", "d2", "d3")
        for x in ("d1", "d2", "d3"):
            end(n("p-dead", x))
        answer(joined((7, "line 7 by d1 d2")))
        (hd / "join-hold").write_text("")
        PV.collect("p-dead")
        for stage in ("t2", "t3", "fix", "t4"):
            end(n("p-dead", "d3", 0, stage))
            r = PV.collect("p-dead")
        ck(step(s, "d3")["status"] == "failed" and step(s, "d2")["status"] == "running" and step(s, "d1")["status"] == "done" and T.putting("p-dead", "d2"),
           "a step that fails for good while another is being joined: only that step is failed; the join goes on", [step(s, x)["status"] for x in ("d1", "d2", "d3")])
        (hd / "join-hold").unlink()
        until("p-dead", lambda a: step(s, "d2")["status"] == "done")
        ck(step(s, "d2")["status"] == "done" and "line 7 by d1 d2\n" in read("p-dead", "src/shared.txt") and clean("p-dead") and T.step_dir("p-dead", "d3").is_dir()
           and runs("p-dead", "d2") == [n("p-dead", "d2")],
           "a step that fails for good while another is being joined: the join still lands in the build's branch, and the failed step's worktree stays for a look")

        # ── 5. a join that fails: the step is failed with the reason, nothing overwritten, never built again ──────────
        s = build("p-cap2", [{"id": "k1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "k2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["k1", "k2"]])
        cmd(n("p-cap2", "k1"), "sed -i 's/^line 3$/line 3 by k1/' src/shared.txt")
        cmd(n("p-cap2", "k2"), "sed -i 's/^line 3$/line 3 by k2/' src/shared.txt")
        start(s, "k1", "k2")
        end(n("p-cap2", "k1")); time.sleep(1.1); end(n("p-cap2", "k2"))
        for f in hd.glob("join-out-*"):
            f.unlink()                       # the Fable run gives no joined text, every time it is asked
        asked0 = len(asks())
        until("p-cap2", lambda a: step(s, "k2")["status"] != "running", 200)
        ck(step(s, "k2")["status"] == "failed" and "could not be put together" in step(s, "k2")["result"] and "not built again" in step(s, "k2")["result"]
           and "kept at commit" in step(s, "k2")["result"],
           "a join that fails: the step is failed with the reason, where its work is kept, and that it was not built again", step(s, "k2"))
        ck("line 3 by k1\n" in read("p-cap2", "src/shared.txt") and "by k2" not in read("p-cap2", "src/shared.txt") and clean("p-cap2")
           and sh("rev-parse", T.build_branch("p-cap2"), cwd=seed) == sh("rev-parse", T.in_ref("k1"), cwd=seed),
           "a join that fails: the build's branch is exactly as it was (the first step's work, nothing of the failed join)")
        kept = sh("rev-parse", T.kept_ref("k2"), cwd=seed)
        ck(kept and "line 3 by k2" in sh("show", f"{kept}:src/shared.txt", cwd=seed) and kept[:10] in step(s, "k2")["result"],
           "a join that fails: nothing of the step is lost: its work is kept under its own ref, named in the result", kept)
        tries = [x for x in T.results("k2") if x.get("try")]
        ck(len(tries) == T.JOIN_MAX and len(asks()) - asked0 == T.JOIN_MAX and runs("p-cap2", "k2") == [n("p-cap2", "k2")],
           "a join that fails: it is tried JOIN_MAX times, each a short join and never a run of the step", [len(tries), len(asks()) - asked0, runs("p-cap2", "k2")])
        ck(T.clash_counts("p-cap2").get("src/shared.txt", 0) >= 1 and step(s, "k1")["status"] == "done",
           "a join that fails: the clash is counted on its file; the step that was in stays done", T.clash_counts("p-cap2"))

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

        # ── 7. git trouble holds, it never drops; while paused nothing is started, and a join still lands ─────────────
        s = build("p-hold", [{"id": "h1", "files": ["src/a.py"], "filesFrom": "splitter"}, {"id": "h2", "files": ["src/b.py"], "filesFrom": "splitter"}], [["h1", "h2"]])
        cmd(n("p-hold", "h1"), "sed -i 's/^line 12$/line 12 by h1/' src/shared.txt")
        cmd(n("p-hold", "h2"), "sed -i 's/^line 12$/line 12 by h2/' src/shared.txt")
        start(s, "h1", "h2")
        end(n("p-hold", "h1")); time.sleep(1.1); end(n("p-hold", "h2"))
        tip = sh("rev-parse", T.build_branch("p-hold"), cwd=seed)
        lock = seed / ".git" / "refs" / "heads" / f"{T.build_branch('p-hold')}.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text("")                  # git cannot move the build's branch: another git holds it
        r = until("p-hold", lambda a: sorted(w["step"] for w in a["waiting"]) == ["h1", "h2"] and all(T.results(x) for x in ("h1", "h2")), 40)
        ck(not r["finished"] and not r["retried"] and sorted(w["step"] for w in r["waiting"]) == ["h1", "h2"] and all(w.get("held") for w in r["waiting"])
           and sh("rev-parse", T.build_branch("p-hold"), cwd=seed) == tip and clean("p-hold"),
           "git trouble: the steps wait and say why; the build's branch is exactly as it was", r)
        ck(all(not x.get("try") for sid in ("h1", "h2") for x in T.results(sid)) and T.clash_counts("p-hold") == {},
           "git trouble: it uses none of the step's put-ins and counts no clash", [T.results(x) for x in ("h1", "h2")])
        ck("line 12 by h2" in (T.step_dir("p-hold", "h2") / "src/shared.txt").read_text() and "line 12 by h1" in (T.step_dir("p-hold", "h1") / "src/shared.txt").read_text(),
           "git trouble: each step's work stays where it was, in its own worktree")
        lock.unlink()
        s.paused = True
        answer(joined((12, "line 12 by h1 h2")))
        before_runs = (hd / "launches").read_text()
        r = until("p-hold", lambda a: all(step(s, x)["status"] == "done" for x in ("h1", "h2")))
        ck(all(step(s, x)["status"] == "done" for x in ("h1", "h2")) and "line 12 by h1 h2\n" in read("p-hold", "src/shared.txt") and clean("p-hold"),
           "git trouble: once git answers, the next passes put both in, the clash joined, even while paused", r)
        ck((hd / "launches").read_text() == before_runs and not r["retried"],
           "paused: nothing is started while the pipeline is paused; a join builds nothing", r)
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
