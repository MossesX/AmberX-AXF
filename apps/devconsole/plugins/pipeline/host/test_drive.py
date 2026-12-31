"""The end of a build (host/drive.py): quick checks before the PR, kept results, red tests sent to the right step's fix.

    python3 apps/devconsole/plugins/pipeline/host/test_drive.py      (exit 1 on a failure)

GitHub and the fix run are stand-ins; precheck, red_blame, test_cache and scripts/ci/checks_select.py are the real
ones. Fails when:
- a red test at the end does not name the step whose files it reads, or the fix brief lacks that step's change and text
- an unchanged check does not use its kept result, or a changed one does not run again
- a fix that touches only notes runs more than the notes' checks
- a red part is not red for the whole (a loop's part in the quick checks, one red check among green ones)
- seven lines of notes without a marker are not put right before the PR, or cost a fix run or a second round
- a fix is checked anywhere but once, on the build's own branch (a fix PR of its own, two check starts)
- a build with one red check lands, or a green one does not
- parts pushed early wait for anything, or the list of every check changes under the selection
"""
from __future__ import annotations

import importlib
import pathlib
import subprocess
import sys
import tempfile
import time
import types

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[4]
PKG = "pipeline_host_drive_t"
_pkg = types.ModuleType(PKG)
_pkg.__path__ = [str(HERE)]
sys.modules[PKG] = _pkg
dv = importlib.import_module(PKG + ".drive")
cs = dv._select_module(REPO)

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
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True).stdout.strip()


def scratch_repo() -> pathlib.Path:
    d = pathlib.Path(tempfile.mkdtemp(prefix="drive-"))
    git(d, "init", "-q")
    git(d, "config", "user.email", "test@example.invalid")
    git(d, "config", "user.name", "drive test")
    (d / "README.md").write_text("scratch\n")
    git(d, "add", "-A")
    git(d, "commit", "-q", "-m", "start")
    return d


class FakeGitHub:
    """GitHub, stood in: records every call, answers results from a queue, never waits."""

    def __init__(self, results=None):
        self.calls: list[tuple] = []
        self.results_q = list(results or [])
        self.prs = 0

    def push(self, wt, branch):
        self.calls.append(("push", branch))
        return git(wt, "rev-parse", "HEAD") or "0" * 40

    def open_pr(self, item, wt, branch, draft):
        self.calls.append(("open_pr", branch, draft))
        if self.prs:
            return {"number": 7, "url": "u", "draft": self._draft, "created": False}
        self.prs += 1
        self._draft = draft
        return {"number": 7, "url": "u", "draft": draft, "created": True}

    def ready(self, number, wt):
        self.calls.append(("ready", number))
        self._draft = False

    def start_checks(self, branch, head, wt, only=None):
        self.calls.append(("start_checks", branch, tuple(only) if only is not None else None))

    def results(self, branch, head, wt):
        self.calls.append(("results", branch))
        return self.results_q.pop(0) if self.results_q else {"state": "waiting"}

    def changed(self, wt, since):
        return [x for x in git(wt, "diff", "--name-only", f"{since}..HEAD").splitlines() if x]

    def head(self, wt):
        return git(wt, "rev-parse", "HEAD")

    def merge(self, item, number, head, wt):
        self.calls.append(("merge", number))
        return {"number": number, "sha": "abc", "note": "merged"}

    def named(self, kind):
        return [c for c in self.calls if c[0] == kind]


item = {"id": "p-test", "title": "A test build"}
print("\nThe end of a build (host/drive.py)")

# ── a red test at the end names the right step, and its fix brief carries that step's change and text ───────────────
d = scratch_repo()
(d / "pkg").mkdir()
(d / "pkg/alpha.py").write_text("def a():\n    return 1\n")
(d / "pkg/beta.py").write_text("def b():\n    return 2\n")
(d / "tests").mkdir()
(d / "tests/test_beta.py").write_text("from pkg.beta import b\n\ndef test_b():\n    assert b() == 3\n")
git(d, "add", "-A")
git(d, "commit", "-q", "-m", "two steps")
steps = [{"id": "s1", "title": "Alpha", "text": "Make alpha."}, {"id": "s2", "title": "Beta", "text": "Make beta return two."}]
changed_by = {"s1": ["pkg/alpha.py"], "s2": ["pkg/beta.py"]}
diffs = {"s1": "+def a():", "s2": "+def b():\n+    return 2"}
all_checks = ["Python tests", "Notes check"]
cache = pathlib.Path(tempfile.mkdtemp(prefix="drive-cache-"))
table_reads = {"Python tests": ["pkg/alpha.py", "pkg/beta.py", "tests/test_beta.py"], "Notes check": ["README.md"]}
reads_of = lambda n: table_reads.get(n, ["README.md"])  # noqa: E731
red_out = "FAILED tests/test_beta.py::test_b - assert 2 == 3"
gh = FakeGitHub([{"state": "done", "checks": {"Python tests": {"state": "fail", "out": red_out}, "Notes check": {"state": "pass"}}, "output": red_out}])
end = dv.at_end(item, d, gh, steps=steps, changed_by_step=changed_by, diffs=diffs, all_checks=all_checks,
                reads_of=reads_of, repo_root=d, head=git(d, "rev-parse", "HEAD"), folder=cache)
check(end["state"] == "red" and end["red"] == ["Python tests"], "the end is red on the red check", end.get("red"))
check([b["step"] for b in end["blame"]] == ["s2"], "the red test names the step whose files it reads (s2, not s1)", end["blame"])
brief = end["blame"][0]["brief"] if end["blame"] else ""
check("return 2" in brief and "Make beta return two." in brief and "assert 2 == 3" in brief,
      "the fix brief carries that step's change, its text and the red output")

# ── a fix is checked once, on the build's branch; a fix that touches only notes runs only the notes' checks ────────
fixed = []


def notes_fix(it, wt, text, **kw):
    fixed.append(kw)
    p = wt / "_claude/memory/STATUS.md"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("- a line of notes\n")
    git(wt, "add", "-A")
    git(wt, "commit", "-q", "-m", "fix: notes only")
    return {"ok": True}


opens_before = len(gh.named("open_pr"))
r = dv.fix_and_recheck(item, d, gh, notes_fix, end, repo_root=REPO)
pick = dv.select_again(["_claude/memory/STATUS.md"], [], REPO)
check(r["changed"] == ["_claude/memory/STATUS.md"] and fixed and fixed[0].get("step") == "s2",
      "the fix run is handed the blamed step and commits on the build's worktree", r.get("changed"))
starts = gh.named("start_checks")
check(len(starts) == 1 and starts[0][1] == "claude/pv1-p-test" and len(gh.named("open_pr")) == opens_before,
      "a fix is checked once, on the build's branch, with no PR of its own", gh.calls)
table = cs.load_table()
notes_readers = [n for n in pick["run"] if table.get(n) and any(cs.matches("_claude/memory/STATUS.md", pt) for pt in table[n])]
check(pick["run"] and notes_readers == pick["run"] and len(pick["keep"]) > len(pick["run"]),
      "a fix that touches only notes runs only the notes' checks (each one reads the notes)", pick["run"])
check(set(r["rerun"]) == set(pick["run"]) | {"Python tests"} and "Python tests" in r["rerun"],
      "after a fix the red check and the ones the fix touches run again, the rest keep their result", r["rerun"])
check(sorted(pick["run"] + pick["keep"]) == sorted(dv.every_check(REPO)),
      "the list of checks before and after the selection is the same (none dropped)")

# ── an unchanged check uses the kept result; a changed one runs again ───────────────────────────────────────────────
runs = []
res = lambda: (runs.append(1), {"state": "pass"})[1]  # noqa: E731
a = dv.result_of("Notes check", reads_of, d, res, folder=cache)
b = dv.result_of("Notes check", reads_of, d, res, folder=cache)
check(b["kept"] and len(runs) <= 1 and b["result"]["state"] == "pass", "an unchanged check uses the kept result", (a, b, runs))
(d / "README.md").write_text("changed\n")
c = dv.result_of("Notes check", reads_of, d, res, folder=cache)
check(not c["kept"], "a check whose file changed runs again", c)
# at the end: the second round's GitHub runs only the red one; the green one counts by its kept result
(d / "pkg/beta.py").write_text("def b():\n    return 3\n")
gh2 = FakeGitHub([
    {"state": "done", "checks": {"Python tests": {"state": "fail", "out": red_out}, "Notes check": {"state": "pass"}}, "output": red_out},
    {"state": "done", "checks": {"Python tests": {"state": "pass"}}, "output": ""},
])
kw = dict(steps=steps, changed_by_step=changed_by, diffs=diffs, all_checks=all_checks, reads_of=reads_of, repo_root=d, folder=cache)
e1 = dv.at_end(item, d, gh2, head="h1", **kw)
e2 = dv.at_end(item, d, gh2, head="h2", **kw)
check(e1["state"] == "red" and e2["state"] == "green" and "Notes check" in e2["kept"] and "Notes check" not in e2["ran"],
      "the green check keeps its result while nothing it reads changed; the build is green", (e1["state"], e2))

# ── a red part is red for the whole ─────────────────────────────────────────────────────────────────────────────────
check(not dv.needed_green(all_checks, {"Notes check": {"state": "pass"}}, {"Python tests": {"state": "fail"}}, REPO)
      and not dv.needed_green(all_checks, {"Python tests": {"state": "pass"}}, {}, REPO)
      and dv.needed_green(all_checks, {"Notes check": {"state": "pass"}}, {"Python tests": {"state": "pass"}}, REPO),
      "one red check (or one with no result) is red for the whole; all green is green")
loop = {"id": "loop", "group": "notes", "run": "set -e\nfor f in $(echo a b c); do test $f != b; done"}
qp = dv.quick_before_pr(item, d, lambda *a, **k: {"ok": False}, checks=[loop], limit=10)
check(not qp["ok"] and [x["check"] for x in qp["left"]] == ["loop"], "a loop's red part makes the whole quick check red", qp)
gh3 = FakeGitHub([{"state": "done", "checks": {"Python tests": {"state": "pass"}}, "output": ""}])
e3 = dv.at_end(item, d, gh3, head="h3", **{**kw, "all_checks": all_checks + ["Never ran"]})
check(e3["state"] == "incomplete" and e3["missing"] == ["Never ran"], "a check with no result is never counted green", e3)
subprocess.run(["rm", "-rf", str(d)])

# ── seven lines of notes without a marker are put right before the PR and cost no second round ──────────────────────
d = scratch_repo()
(d / "_claude/memory").mkdir(parents=True)
status = d / "_claude/memory/STATUS.md"
status.write_text("# Status\n" + "".join(f"- Line {i}: `apps/devconsole/plugins/build-studio/part{i}.ts` changed.\n" for i in range(7)))
# a stand-in for the notes check (framework/cli/plugin-lifecycle.mjs check), printing what the real one prints
(d / "framework/cli").mkdir(parents=True)
(d / "framework/cli/plugin-lifecycle.mjs").write_text('''import { readFileSync } from "node:fs";
const folder = process.argv[3];
const bad = readFileSync("_claude/memory/STATUS.md", "utf8").split("\\n").map((l, i) => [i + 1, l])
  .filter(([, l]) => l.includes(`plugins/${folder}`) && !l.includes(`axf-not-plugin:${folder}`));
if (bad.length) {
  console.log(`✗ ${folder}:`);
  for (const [n, l] of bad) console.log(`  stale reference _claude/memory/STATUS.md:${n}: ${l}`);
  process.exit(1);
}
''')
git(d, "add", "-A")
git(d, "commit", "-q", "-m", "seven lines brought in without markers")
head = git(d, "rev-parse", "HEAD")
notes_check = {"id": "plugin-lifecycle", "group": "notes", "run": "node framework/cli/plugin-lifecycle.mjs check build-studio"}
fix_runs = []
gh4 = FakeGitHub()
t0 = time.monotonic()
qp = dv.quick_before_pr(item, d, lambda *a, **k: fix_runs.append(k), checks=[notes_check, {"id": "names", "group": "names", "run": "true"}], limit=30)
pr = dv.open_ready(item, d, gh4)
check(qp["ok"] and qp["fixed"] and "7 lines" in qp["fixed"][0], "the seven lines of notes are put right before the PR", qp)
check(not fix_runs and qp["fixRuns"] == 0 and qp["rounds"] == 1, "they cost no fix run and no second round", qp)
check(git(d, "rev-parse", "HEAD~1") == head and git(d, "show", "--name-only", "--format=", "HEAD") == "_claude/memory/STATUS.md",
      "the put-right is committed on the build's branch before the push")
check([c[0] for c in gh4.calls] == ["push", "open_pr", "start_checks"] and time.monotonic() - t0 < 60,
      "then the PR is opened and the checks started once, within the minute", gh4.calls)

# ── what the quick checks leave red goes to one fix run before the PR, then only those checks run again ─────────────
seen = []
flaky = {"id": "rule-x", "group": "rules", "run": "test -f fixed.txt"}
green = {"id": "names", "group": "names", "run": "true"}


def run_spy(wt, limit, checks):
    seen.append([c["id"] for c in checks])
    return dv.precheck.run(wt, limit, checks)


def make_fixed(it, wt, text, **k):
    (wt / "fixed.txt").write_text("1")
    return {"ok": True}


qp = dv.quick_before_pr(item, d, make_fixed, run=run_spy, checks=[flaky, green], limit=10)
check(qp["ok"] and qp["fixRuns"] == 1 and seen == [["rule-x", "names"], ["rule-x"]],
      "a red quick check gets one fix run before the PR, and only it runs again", (qp, seen))
subprocess.run(["rm", "-rf", str(d)])

# ── parts go out early and nothing waits ────────────────────────────────────────────────────────────────────────────
d = scratch_repo()
gh5 = FakeGitHub()
t0 = time.monotonic()
none = dv.push_parts(item, d, gh5, parts_ready=False)
p = dv.push_parts(item, d, gh5, parts_ready=True)
check(not none["pushed"] and p["pushed"] and [c[0] for c in gh5.calls] == ["push", "open_pr", "start_checks"]
      and gh5.calls[1][2] is True and time.monotonic() - t0 < 2, "ready parts are pushed as a draft PR and the checks start at once", gh5.calls)
o = dv.open_ready(item, d, gh5)
check(gh5.named("ready") and len([c for c in gh5.named("open_pr")]) == 2 and gh5.prs == 1,
      "the draft is made ready at the end, never a second PR", gh5.calls)

# ── a build with one red check does not land ────────────────────────────────────────────────────────────────────────
l1 = dv.land(item, d, gh5, number=7, head="h", all_checks=all_checks, kept={"Notes check": {"state": "pass"}},
             ran={"Python tests": {"state": "fail"}}, repo_root=REPO)
check(not l1["landed"] and l1["red"] == ["Python tests"] and not gh5.named("merge"), "a build with one red check does not land", l1)
l2 = dv.land(item, d, gh5, number=7, head="h", all_checks=all_checks, kept={"Notes check": {"state": "pass"}},
             ran={"Python tests": {"state": "pass"}}, repo_root=REPO)
check(l2["landed"] and len(gh5.named("merge")) == 1, "every check green, by a kept result or a new one: it lands", l2)
subprocess.run(["rm", "-rf", str(d), str(cache)])

print(f"\n{passed} passed, {len(fails)} failed")
if fails:
    for f in fails:
        print(f"  - {f}")
    sys.exit(1)
