"""Quick checks before the PR, with small things put right by themselves (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_precheck.py      (exit 1 on a failure)

Loads host/precheck.py on its own. Fails when:
- the quick checks are not read from CI as it is (the workflow's jobs, the registry's own commands), or one of the
  groups (rules, notes, names, plugin check) is missing
- seven lines of notes without a marker (the real notes check, plugin-lifecycle.mjs, on a scratch worktree) are not
  put right and committed, or the notes check is not green after; a check that was green is run again
- a list that is out of date is not made again with its own make command, or the change is not committed
- a real rule break, or a stale line in code, changes anything (a file, a commit) or is not reported
- a run with a check that hangs does not end within its limit, or the hanging check is not reported
- a loop's red part does not make the whole check red
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile
import time

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[4]
_spec = importlib.util.spec_from_file_location("pipeline_precheck", HERE / "precheck.py")
pc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pc)

fails: list[str] = []
passed = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed
    if ok:
        passed += 1
        print(f"  ok  {what}")
    else:
        fails.append(what)
        print(f"  FAIL {what}" + (f"  (got {got!r})" if got is not None else ""))


def git(cwd, *args) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    return r.stdout.strip()


def scratch_repo() -> pathlib.Path:
    d = pathlib.Path(tempfile.mkdtemp(prefix="precheck-"))
    git(d, "init", "-q")
    git(d, "config", "user.email", "test@example.invalid")
    git(d, "config", "user.name", "precheck test")
    (d / "README.md").write_text("scratch\n")
    git(d, "add", "-A")
    git(d, "commit", "-q", "-m", "start")
    return d


print("\nQuick checks before the PR (host/precheck.py)")

# ── the checks are CI's own ─────────────────────────────────────────────────────────────────────────────────────────
qc = pc.quick_checks(REPO)
reg = {c["id"]: c for c in pc.registry(REPO)}
groups = {c["group"] for c in qc}
check(groups == {"rules", "notes", "names", "plugin"}, "the quick checks hold rules, notes, names and the plugin check", groups)
check(all(c["run"] == reg[c["id"]]["run"] for c in qc), "every quick check's command is the registry's own, never a copy")
check(all(reg[c["id"]]["job"] in pc.workflow_jobs(REPO) for c in qc), "every quick check is in a job the CI workflow's sweep runs")
ids = {c["id"] for c in qc}
check({"plugin-lifecycle", "check-framework-rules", "plugins-check", "plugin-instances-check"} <= ids,
      "the notes, rules, plugin and names checks CI runs are all there", sorted(ids))

# ── a loop's parts: the same command per item, a red part is red for the whole ─────────────────────────────────────
d = scratch_repo()
loop = {"id": "loop", "group": "notes", "run": "set -e\nfor f in $(echo a b c); do test $f != b; done"}
parts = pc.parts_of(loop, d, time.monotonic() + 10)
check(parts == ["f=a; test $f != b", "f=b; test $f != b", "f=c; test $f != b"], "a for loop is split into one part per item", parts)
r = pc.run(d, 10, [loop])
check(not r["ok"] and [x["check"] for x in r["left"]] == ["loop"], "one red part makes the whole check red", r["left"])

# ── a real rule break and a stale line in code are left alone, and reported ─────────────────────────────────────────
head = git(d, "rev-parse", "HEAD")
(d / "apps").mkdir()
(d / "apps" / "x.ts").write_text("import y from '../console-web/plugins/build-studio/y'\n")
git(d, "add", "-A")
git(d, "commit", "-q", "-m", "code")
head = git(d, "rev-parse", "HEAD")
rule = {"id": "rule-x", "group": "rules", "run": "echo 'rule-own-pickers: apps/x.ts:1 uses a <select>'; exit 1"}
code = {"id": "plugin-lifecycle", "group": "notes",
        "run": "printf '✗ build-studio:\\n  stale reference apps/x.ts:1: import y from ../console-web/plugins/build-studio/y\\n'; exit 1"}
r = pc.run(d, 10, [rule, code])
check(sorted(x["check"] for x in r["left"]) == ["plugin-lifecycle", "rule-x"] and not r["fixed"],
      "a real rule break and a stale line in code are reported, nothing put right", r)
check(git(d, "rev-parse", "HEAD") == head and git(d, "status", "--porcelain") == "" and not r["committed"],
      "nothing changed: no file, no commit")
check(any("<select>" in x["out"] for x in r["left"]), "the report carries what the check said")

# ── a list that is out of date is made again with its own make command ──────────────────────────────────────────────
lists = d / pc.PIPELINE_LISTS
lists.parent.mkdir(parents=True)
lists.write_text('''import json, pathlib, sys
root = pathlib.Path(__file__).resolve().parents[5]
want = json.dumps(sorted(p.name for p in (root / "items").iterdir()))
out = root / "lists.json"
if "--write" in sys.argv:
    out.write_text(want)
elif not out.exists() or out.read_text() != want:
    print("lists.json is out of date: run python3 apps/devconsole/plugins/pipeline/host/lists.py --write"); sys.exit(1)
''')
(d / "items").mkdir()
(d / "items" / "one").write_text("1")
subprocess.run(["python3", str(lists), "--write"], cwd=d)
(d / "items" / "two").write_text("2")
git(d, "add", "-A")
git(d, "commit", "-q", "-m", "a new item, the list not made again")
head = git(d, "rev-parse", "HEAD")
lc = {"id": "pipeline-lists", "group": "plugin", "run": f"python3 {pc.PIPELINE_LISTS} --check"}
green = {"id": "names-green", "group": "names", "run": "true"}
r = pc.run(d, 20, [lc, green])
check(r["ok"] and r["fixed"] and "lists.py --write" in r["fixed"][0], "the out-of-date list is made again and the check is green", r)
check(r["rerun"] == ["pipeline-lists"], "only the red check is run again", r["rerun"])
check(git(d, "rev-parse", "HEAD~1") == head and git(d, "show", "--name-only", "--format=", "HEAD") == "lists.json"
      and "list made again" in git(d, "log", "-1", "--format=%B"), "committed: only the list, with a plain message")

# ── a check that hangs is ended at the limit ────────────────────────────────────────────────────────────────────────
t0 = time.monotonic()
r = pc.run(d, 2, [{"id": "hangs", "group": "rules", "run": "sleep 40"}, green])
took = time.monotonic() - t0
check(took < 5 and r["seconds"] < 5, "a run with a hanging check ends within its limit", round(took, 2))
check([x["check"] for x in r["left"]] == ["hangs"] and "ended" in r["left"][0]["out"], "the hanging check is reported as ended", r["left"])
subprocess.run(["rm", "-rf", str(d)])

# ── seven lines of notes without a marker: the real notes check, on a scratch worktree ──────────────────────────────
real = reg["plugin-lifecycle"]["run"]
body = pc.FOR_RE.match([ln.strip() for ln in real.split("\n") if ln.strip().startswith("for ")][0]).group(3)
notes_check = {"id": "plugin-lifecycle", "group": "notes", "run": f"set -e\nfor f in $(echo build-studio); do {body}; done"}
wt = pathlib.Path(tempfile.mkdtemp(prefix="precheck-wt-")) / "wt"
subprocess.run(["git", "worktree", "add", "-q", "--detach", str(wt), "HEAD"], cwd=REPO, check=True)
try:
    git(wt, "config", "user.email", "test@example.invalid")
    git(wt, "config", "user.name", "precheck test")
    status = wt / "_claude/memory/STATUS.md"
    seven = [f"- Line {i} of a step's notes: `apps/devconsole/plugins/build-studio/screen/part{i}.ts` changed." for i in range(7)]
    status.write_text(status.read_text().rstrip("\n") + "\n" + "\n".join(seven) + "\n")
    git(wt, "commit", "-q", "-am", "notes brought in without markers")
    head = git(wt, "rev-parse", "HEAD")
    red = subprocess.run(["bash", "-eo", "pipefail", "-c", f"f=build-studio; {body}"], cwd=wt, capture_output=True, text=True)
    check(red.returncode != 0 and red.stdout.count("stale reference _claude/memory/STATUS.md") == 7,
          "before: the notes check is red on the seven lines", red.stdout[-400:])
    r = pc.run(wt, 60, [notes_check, {"id": "names-green", "group": "names", "run": "true"}])
    check(r["ok"] and r["fixed"] == ["marker axf-not-plugin added to 7 lines of notes in _claude/memory/STATUS.md"],
          "the seven lines are put right and the notes check is green", r)
    check(r["rerun"] == ["plugin-lifecycle"], "a fix that touches only notes runs only the notes' check again", r["rerun"])
    text = status.read_text().split("\n")
    check(sum(1 for ln in text if ln.endswith(pc.marker_for("build-studio"))) >= 7, "each line ends with the marker the notes check takes")
    check(git(wt, "rev-parse", "HEAD~1") == head and git(wt, "show", "--name-only", "--format=", "HEAD") == "_claude/memory/STATUS.md"
          and "7 lines of notes" in git(wt, "log", "-1", "--format=%B"), "committed: only the notes file, with a plain message")
    again = subprocess.run(["bash", "-eo", "pipefail", "-c", f"f=build-studio; {body}"], cwd=wt, capture_output=True, text=True)
    check(again.returncode == 0, "after: the same notes check, run as CI runs it, is green", again.stdout[-300:])
finally:
    subprocess.run(["git", "worktree", "remove", "--force", str(wt)], cwd=REPO, capture_output=True)
    subprocess.run(["rm", "-rf", str(wt.parent)])

print(f"\n{passed} passed, {len(fails)} failed")
if fails:
    for f in fails:
        print(f"  - {f}")
    sys.exit(1)
