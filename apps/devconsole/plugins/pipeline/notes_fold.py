"""The status and notes files every step writes no longer make steps wait (Dec 27 2026).

The same scenarios, with the same expected answers, for both copies of the pipeline: this file is kept word for word
the same in Pipeline v1 (the old console) and in the new console's pipeline, and each copy's test.py runs it against its
own code. Nothing of the other copy is read.

    run(PV, check, tmp)   PV = the pipeline module (splitter, launcher, notes, jam, prci, open_pr), check(ok, name)

A real scratch repo with a bare origin and a stub gh. Covers: three steps side by side each adding notes (the split,
the fence, the PR's commit: every line once, in step order, the notes files gone, tracker.json made again), a step that
fails and runs again (its own file, written again, nothing twice; a fold cut off half way), a build with one step (with
notes and without), text a notes file holds under no heading (it is status, not lost), and a queued build's list told to Build
Studio without the status and notes files (the hold between builds).
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable

STATUS = "_claude/memory/STATUS.md"
THREADS = "_claude/THREADS.md"
DECISIONS = "_claude/memory/decisions.md"
TRACKER_MJS = """import { readFileSync, writeFileSync } from 'node:fs';
const want = JSON.stringify({ made: JSON.parse(readFileSync('framework/catalog/status.json', 'utf8')) }) + '\\n';
if (process.argv.includes('--check')) process.exit(readFileSync('tracker.json', 'utf8') === want ? 0 : 1);
writeFileSync('tracker.json', want);
"""
GH = """#!/bin/bash
echo "$*" >> "$(dirname "$0")/gh.log"
case "$1 $2" in
  "pr create") echo "https://github.com/x/y/pull/7" ;;
  "pr list") echo "[]" ;;
esac
exit 0
"""


def sh(*args: str, cwd: Path) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise AssertionError(f"git {' '.join(args)}: {r.stderr.strip()[:300]}")
    return r.stdout.strip()


def scratch(tmp: Path) -> tuple[Path, Path]:
    """(origin's checkout, the pipeline's data dir): a repo with the three shared logs, a tracker made from a catalog,
    changes/ and sessions/, pushed to a bare origin as main."""
    base = tmp / "notes-fold"
    shutil.rmtree(base, ignore_errors=True)
    seed, bare, data = base / "seed", base / "origin.git", base / "data"
    files = {
        STATUS: "# Status\n\nold status line\n", THREADS: "# Threads\n\n- old thread\n", DECISIONS: "# Decisions\n\n- old decision\n",
        "tracker.json": '{"made":{"n":0}}\n', "framework/catalog/status.json": json.dumps({"n": 0}) + "\n",
        "framework/cli/tracker.mjs": TRACKER_MJS, "changes/README.md": "x\n", "sessions/README.md": "x\n",
        "src/a.py": "a\n", "src/b.py": "b\n", "src/c.py": "c\n",
    }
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
    return seed, data


def run(PV: Any, check: Callable[..., None], tmp: Path) -> dict[str, Any]:
    def ck(ok: Any, name: str, detail: Any = "") -> None:
        if not ok and detail != "":
            print(f"      {str(detail)[:1200]}")
        check(bool(ok), name)

    N, SP, L = PV.notes, PV.splitter, PV.launcher
    seed, data = scratch(tmp)
    digest: dict[str, Any] = {}
    gh = data / "gh"
    gh.write_text(GH)
    gh.chmod(0o755)
    headless = data / "headless.sh"
    headless.write_text("#!/bin/bash\n")
    env = {"AXF_PIPELINE_V1_DIR": str(data), "AXF_PIPELINE_GH": str(gh), "AXF_PIPELINE_HEADLESS": str(headless)}
    before = {k: os.environ.get(k) for k in env}
    os.environ.update(env)

    def worktree(bid: str) -> Path:
        wt = data / "worktrees" / bid
        sh("worktree", "add", "-q", "-b", f"claude/pv1-{bid}", str(wt), "origin/main", cwd=seed)
        return wt

    def put(wt: Path, rel: str, body: str) -> None:
        (wt / rel).parent.mkdir(parents=True, exist_ok=True)
        (wt / rel).write_text(body)

    def note(wt: Path, bid: str, sid: str, body: str) -> None:
        put(wt, N.note_file(bid, sid), body)

    def build(bid: str, steps: list[dict[str, Any]]) -> dict[str, Any]:
        return {"id": bid, "title": f"Build {bid}", "status": "building",
                "steps": [{"status": "done", "brief": f"Step: {s['id']}", "title": s["id"], **s} for s in steps]}

    class Studio:
        """Build Studio as open_pr needs it: one building build with every step done."""

        def __init__(self, b: dict[str, Any]):
            self.b, self.reports = b, []

        def running(self) -> list[dict[str, Any]]:
            return [self.b]

        def control(self) -> dict[str, Any]:
            return {"paused": False}

        def parallel_groups(self, _id: str) -> list[list[str]]:
            return [[s["id"] for s in self.b["steps"]]]

        def report(self, rep: dict[str, Any], by: str = "") -> dict[str, Any]:
            self.reports.append(rep)
            return {"ok": True, "item": self.b}

    def open_pr(b: dict[str, Any]) -> tuple[dict[str, Any], Studio]:
        st, old = Studio(b), PV.studio
        PV.studio = lambda: st
        try:
            return PV.open_pr(b["id"]), st
        finally:
            PV.studio = old

    def at_origin(bid: str, rel: str) -> str:
        return sh("show", f"claude/pv1-{bid}:{rel}", cwd=data.parent / "origin.git")

    try:
        # ── what counts as a status or notes file ────────────────────────────────────────────────────────────────────
        yes = [STATUS, THREADS, DECISIONS, "tracker.json", "changes/", "changes", "changes/2026/12/chg-1.json", "sessions/archive/x.json",
               "./_claude/THREADS.md", N.note_file("p-1", "s1")]
        no = ["_claude/", "_claude/memory/docs/x.md", "_claude/builds/reports/x.md", "CLAUDE.md", "framework/catalog/status.json", "src/tracker.json"]
        ck(all(N.is_notes(p) for p in yes) and not any(N.is_notes(p) for p in no),
           "notes: the three shared logs, tracker.json, changes/, sessions/ and a step's notes file; reports, docs and code are not",
           [[p for p in yes if not N.is_notes(p)], [p for p in no if N.is_notes(p)]])
        ck(N.note_file("p-1", "s1") == "_claude/builds/notes/p-1/s1.md", "notes: a step's file is named after the build and the step")

        # ── 1. three steps side by side, each adding notes ───────────────────────────────────────────────────────────
        bid = "p-three"
        plan = build(bid, [
            {"id": "s1", "files": ["src/a.py", "framework/catalog/status.json", STATUS, THREADS, "tracker.json"], "filesFrom": "plan"},
            {"id": "s2", "files": ["src/b.py", STATUS, "changes/"], "filesFrom": "plan"},
            {"id": "s3", "files": ["src/c.py", DECISIONS, "sessions/2026/12/x.json", STATUS], "filesFrom": "plan"}])

        def no_model(_p: str, _r: Path) -> tuple[str, str]:
            raise AssertionError("the model pass was asked")

        r1 = SP.split({**plan, "model": "opus"}, seed, asker=no_model)   # the model set by hand: no pass is needed for a model either
        ck([x["files"] for x in r1["steps"]] == [["src/a.py", "framework/catalog/status.json"], ["src/b.py"], ["src/c.py"]] and [x["after"] for x in r1["steps"]] == [[], [], []]
           and all(not x["filled"] and x["filesFrom"] == "plan" and x["notes"] for x in r1["steps"]),
           "three steps: the splitter takes the status and notes files out of every list; no step waits for another over them", r1)
        ck(SP.needs_files(plan, seed) and SP.fills({"files": [STATUS, "tracker.json"]}, seed) and not SP.fills({"files": ["src/a.py", STATUS]}, seed),
           "three steps: a queued build that lists them is worked out before it is taken; a list of only those is a step with no list")
        log = SP.explain([["s1", "s2", "s3"]], [{**s, "files": x["files"]} for s, x in zip(plan["steps"], r1["steps"])], r1)
        ck(any(ln.startswith("round 1: step 1, 2, 3 side by side") for ln in log) and sum("status and notes files are not counted" in ln for ln in log) == 3,
           "three steps: one round, and the split log says the status and notes files are not counted", log)
        for s, x in zip(plan["steps"], r1["steps"]):   # what Build Studio holds after the split's report
            s["files"] = x["files"]
        wt = worktree(bid)
        since = sh("rev-parse", "HEAD", cwd=wt)
        lp = L.launch_plan({**plan, "steps": [{**s, "status": "todo"} for s in plan["steps"]]}, "s2")
        ck(N.note_file(bid, "s2") in lp["brief"] and lp["brief"].count(N.BRIEF_MARK) == 1 and L.with_notes(bid, "s2", lp["brief"]) == lp["brief"],
           "three steps: every step's brief names its own notes file, once", lp["brief"][-700:])
        ck(N.note_file(bid, "s2") in PV.jam.retry_brief(lp["brief"], "t2", [], since), "a re-run's brief names the same notes file")
        # the runs, in the order 3, 1, 2 (side by side nobody knows who writes first)
        put(wt, "src/c.py", "c2\n")
        note(wt, bid, "s3", f"## {DECISIONS}\n- s3 decision\n\n## {STATUS}\ns3 status, first paragraph\n\ns3 status, second paragraph\n")
        put(wt, "sessions/2026/12/x.json", "{}\n")
        put(wt, "src/a.py", "a2\n")
        put(wt, "framework/catalog/status.json", json.dumps({"n": 1}) + "\n")
        note(wt, bid, "s1", f"## {THREADS}\n- s1 thread\n\n## {STATUS}\ns1 status\n")
        put(wt, "src/b.py", "b2\n")
        put(wt, "changes/2026/12/chg-1.json", "{}\n")
        note(wt, bid, "s2", "    ## STATUS\ns2 status\n## Not a shared file\nstill s2 status\n")
        fin = {sid: L.finish_step(plan, sid, wt, since, siblings=[x for x in ("s1", "s2", "s3") if x != sid]) for sid in ("s1", "s2", "s3")}
        ck(all(f["steps"][0]["status"] == "done" and f["outside"] == [] for f in fin.values())
           and not any(N.is_notes(x) for f in fin.values() for x in f["steps"][0]["files"])
           and all(N.note_file(bid, sid) in fin[sid][L.NOTES_TOO] for sid in fin),
           "three steps: a step's notes file, another step's, changes/ and sessions/ never fail a step for a file outside its list, and are never its files",
           {k: [v["steps"][0], v["outside"]] for k, v in fin.items()})
        put(wt, "src/stray.py", "x\n")
        f_out = L.finish_step({**plan, "steps": [{**s, "files": ["src/a.py"]} if s["id"] == "s1" else {**s, "files": ["src/b.py", "src/c.py", "framework/catalog/status.json"]} for s in plan["steps"]]},
                              "s1", wt, since, siblings=["s2", "s3"])
        (wt / "src/stray.py").unlink()
        ck(f_out["steps"][0]["status"] == "failed" and f_out["outside"] == ["src/stray.py"], "the fence still holds for real files: a file outside the list fails the step", f_out)
        r, st = open_pr(plan)
        status = at_origin(bid, STATUS) if r.get("state") == "opened" else ""
        tree = sh("ls-tree", "-r", "--name-only", f"claude/pv1-{bid}", cwd=data.parent / "origin.git").splitlines() if status else []
        ck(r.get("state") == "opened" and status == "# Status\n\nold status line\n\ns1 status\n\ns2 status\n## Not a shared file\nstill s2 status\n\n"
           "s3 status, first paragraph\n\ns3 status, second paragraph".rstrip("\n") and not any(p.startswith(N.NOTES_DIR) for p in tree),
           "three steps: the PR's commit holds every step's lines once, at the end of the shared file, in step order; the notes files are gone", [r, status])
        ck(status and at_origin(bid, THREADS).endswith("- old thread\n\n- s1 thread") and at_origin(bid, DECISIONS).endswith("- old decision\n\n- s3 decision")
           and "changes/2026/12/chg-1.json" in tree and "sessions/2026/12/x.json" in tree and sh("status", "--porcelain", cwd=wt) == "",
           "three steps: each shared file gets its own lines; changes/ and sessions/ files land as they are; nothing is left uncommitted")
        ck(st.reports and st.reports[-1].get("status") == "testing" and "notes of 3 steps added to 3 shared files" in st.reports[-1].get("note", ""),
           "three steps: the report to Build Studio says the notes were brought together", st.reports[-1:])
        if shutil.which("node"):
            ck(status and json.loads(at_origin(bid, "tracker.json")) == {"made": {"n": 1}} and r["notes"]["tracker"] == "made again",
               "three steps: tracker.json is made again once from what the steps left in the catalog", r.get("notes"))
        r2, _ = open_pr(plan)   # a second pass (the report was lost, say): nothing to add, nothing twice
        ck(r2.get("state") == "opened" and at_origin(bid, STATUS) == status and r2["notes"]["added"] == [] and not r2["committed"],
           "three steps: a second pass adds nothing: every line is there once", r2)
        digest["three"] = [status, r["notes"]["added"]]

        # ── 2. a step that fails and runs again ──────────────────────────────────────────────────────────────────────
        bid = "p-again"
        plan = build(bid, [{"id": "s1", "files": ["src/a.py"], "filesFrom": "plan"}, {"id": "s2", "files": ["src/b.py"], "filesFrom": "plan"}])
        wt = worktree(bid)
        since = sh("rev-parse", "HEAD", cwd=wt)
        put(wt, "src/a.py", "half\n")
        note(wt, bid, "s1", f"## {STATUS}\ns1 status (first try)\n")
        f1 = L.finish_step(plan, "s1", wt, since, ok=False, result="the run ended with exit 1", siblings=["s2"])
        put(wt, "src/b.py", "b2\n")
        note(wt, bid, "s2", f"## {STATUS}\ns2 status\n")
        # the re-run finds its own file and writes it again (same name: the build and the step)
        put(wt, "src/a.py", "whole\n")
        note(wt, bid, "s1", f"## {STATUS}\ns1 status\n")
        f2 = L.finish_step(plan, "s1", wt, since, siblings=["s2"])
        ck(f1["steps"][0]["status"] == "failed" and f2["steps"][0]["status"] == "done" and f2["steps"][0]["files"] == ["src/a.py"]
           and len(list((wt / N.NOTES_DIR / bid).glob("*.md"))) == 2,
           "fails and runs again: the re-run writes the same notes file again, never a second one", [f1, f2])
        # a fold cut off half way: the lines are in the shared file, a notes file is still there
        saved = (wt / N.note_file(bid, "s2")).read_text()
        first = N.fold(wt, plan, tracker=False)
        note(wt, bid, "s2", saved)
        second = N.fold(wt, plan, tracker=False)
        text = (wt / STATUS).read_text()
        ck([a["step"] for a in first["added"]] == ["s1", "s2"] and second["added"] == [] and second["twice"] == [{"step": "s2", "file": STATUS}]
           and text == "# Status\n\nold status line\n\ns1 status\n\ns2 status\n" and "first try" not in text
           and not (wt / N.NOTES_DIR).exists(),
           "fails and runs again: the failed try's lines are not there, the re-run's are there once; a fold cut off half way adds nothing twice", [first, second, text])
        digest["again"] = [text, second["note"]]

        # ── 3. a build with one step ─────────────────────────────────────────────────────────────────────────────────
        bid = "p-one"
        plan = build(bid, [{"id": "only", "files": ["src/a.py"], "filesFrom": "plan"}])
        wt = worktree(bid)
        put(wt, "src/a.py", "one\n")
        note(wt, bid, "only", f"## {STATUS}\nthe one step's status\n\n## {THREADS}\n- the one step's thread\n")
        r, _ = open_pr(plan)
        ck(r.get("state") == "opened" and at_origin(bid, STATUS).endswith("old status line\n\nthe one step's status")
           and at_origin(bid, THREADS).endswith("- old thread\n\n- the one step's thread") and at_origin(bid, DECISIONS) == "# Decisions\n\n- old decision",
           "one step: its lines are added the same way; a shared file it has no lines for is not touched", r)
        bid = "p-quiet"
        plan = build(bid, [{"id": "only", "files": ["src/b.py"], "filesFrom": "plan"}])
        wt = worktree(bid)
        put(wt, "src/b.py", "quiet\n")
        r, _ = open_pr(plan)
        changed = sh("diff", "--name-only", "main", f"claude/pv1-{bid}", cwd=data.parent / "origin.git").splitlines()
        ck(r.get("state") == "opened" and changed == ["src/b.py"] and r["notes"]["note"] == "no notes to bring together" and "notes" not in r["note"],
           "one step, no notes: nothing but its own file changes, and nothing is said about notes", [r, changed])
        digest["one"] = changed

        # ── 4. text under no heading is never lost      ─────────────────────────────────────────────────────────────
        bid = "p-loose"
        plan = build(bid, [{"id": "s1", "files": ["src/a.py"], "filesFrom": "plan"}])
        wt = worktree(bid)
        note(wt, bid, "s1", f"a line under no heading\n\n## {STATUS}\nplaced\n")
        got = N.fold(wt, plan, tracker=False)
        ck(not (wt / N.note_file(bid, "s1")).exists() and (wt / STATUS).read_text().endswith("old status line\n\na line under no heading\n\nplaced\n")
           and got["kept"] == [] and N.fold(wt, plan, tracker=False)["added"] == [],
           "text under no heading is not lost: it goes to STATUS.md, before the step's status lines", got)

        # ── 5. the hold between builds: a queued build's own list is told again without the status and notes files ──
        class Queue:
            def __init__(self, q: list[dict[str, Any]]):
                self.q, self.reports = q, []

            def control(self) -> dict[str, Any]:
                return {"paused": False}

            def queued(self) -> list[dict[str, Any]]:
                return self.q

            def report(self, rep: dict[str, Any], by: str = "") -> dict[str, Any]:
                self.reports.append(rep)
                it = next(x for x in self.q if x["id"] == rep["id"])
                for sr in rep.get("steps") or []:
                    next(x for x in it["steps"] if x["id"] == sr["id"]).update({k: sr[k] for k in ("files", "filesFrom", "after") if k in sr})
                return {"ok": True}

        q = Queue([{"id": "q1", "title": "Queued", "steps": [{"id": "t1", "title": "x", "files": ["src/a.py", STATUS, "tracker.json"], "filesFrom": "plan", "status": "todo"},
                                                           {"id": "t2", "title": "y", "files": ["src/b.py"], "filesFrom": "plan", "status": "todo"}]}])
        old_root = L.root
        L.root = lambda: seed
        PV._PRESPLIT.clear()
        try:
            PV.work_out_queued(q, "test")
            again = PV.work_out_queued(q, "test")
        finally:
            L.root = old_root
        ck(len(q.reports) == 1 and q.reports[0]["steps"] == [{"id": "t1", "status": "todo", "files": ["src/a.py"], "filesFrom": "plan", "after": []}] and again == [],
           "before the take: a queued build's list is told to Build Studio without the status and notes files (still the plan's list), once", q.reports)
        digest["queued"] = [r["steps"] for r in q.reports]
    finally:
        for k, v in before.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return digest
