"""The pipeline's fixer (brought over from Pipeline v1): one headless fix run for a build whose PR went red (status `fix-pr`).

PIPELINE.md: a fix goes out as **its own PR**, so a fix gets its own branch and worktree, never the build's:

- attempt `n` (= the build's fix PRs so far + 1, at most Build Studio's `fixCap`, read from `build-studio@1.control()`)
  works in `<data>/worktrees/<build id>-fix<n>` on branch `claude/pv1-<build id>-fix<n>`, made off the build's pushed
  branch (`origin/claude/pv1-<build id>`);
- the **fix brief** is the only hand-over: the build's rules, the PR and the attempt, the failing jobs, the tail of the
  failing CI log (`gh run view <run> --log-failed`, capped), then `Done means:` (FIX_DONE_MEANS);
- the run is the same launch as a step (launcher.start_step: prepare once, brief file, start commit kept as
  `refs/pv1/fix<n>`, `deploy/claude-headless.sh` detached) on the build's model, Opus or Fable only.

Pushing the fix, opening its PR and reporting `fixPr` (Build Studio then works out what it retests) is the next piece.

**The test guard** (`weakened`): before an ended fix run is pushed, its whole change since the start ref (committed or
not) is read, and a fix that goes green by weakening the checks is refused, never pushed: a test or check file deleted or
moved out of the tests; test functions or assertions removed (net, so a rewritten assertion is not one); a skip added
(`pytest.skip`, `@unittest.skip`, `it.skip`, `xit`, `@Ignore`, an early `exit(0)`) or an assertion made always true; a
ratchet baseline (`*baseline*.json`) whose counts go up, or that is deleted; a CI workflow told to ignore failures
(`continue-on-error: true`, `|| true`, `if: false`). collect_fix reports such an attempt `refused` (it counts toward the
cap, its worktree is kept for a look), and the next attempt's brief says why the last one was refused.

**A conflict with main** (land found the PR CONFLICTING: main moved while the build ran; the build's `ci.state` is
`conflict`): the fix run is a conflict fix. Before it starts, `merge_main` makes its worktree as usual, fetches main and
runs `git merge --no-ff --no-edit origin/main` there, leaving the conflicts in the files; the brief (`conflict_brief`)
names those files and says to keep both sides. When the run ends, collect-fix refuses it unless main really is merged
in (`merged_main`: the merge still in progress or committed since the start) and no conflict marker is left
(`unresolved`); the test guard skips whatever only takes main's side (`weakened(..., theirs=<main>)`: a test main itself
removed is not the fix's doing). The pipeline then commits the merge and opens the fix PR like any other.

**Where a fix run goes: the switch (Jan 2 2027).** A fix run and a conflict fix go where Build Studio's switch says,
RunPod or the VPS, through the launcher's one place for it (`launcher.start_step` with the plan's `switch`: the
build's last step as Build Studio lists it, since `pipeline.step` runs only a step of the build and no step of a
build in fix-pr runs then). `start(plan, ...)` is how fix_pr starts one:

- it has to **wait** (RunPod's own reasons, no keys, the start point not pushed, Build Studio not answering while
  the fallback is off): nothing was started, no attempt is used, and a conflict fix's worktree is put back where it
  was (the merge is made again on the next try);
- a **conflict fix on a build pod**: the pod starts from GitHub, and a merge in progress cannot be pushed, so the
  merge is committed first with the conflict markers still in the files (`seal`) and the brief says so; the pod
  resolves them and commits on top. `merged_main` finds that merge commit, `unresolved` that no marker is left;
- a pod that **dies** (`back_in_line`): its end is exit `launcher.BACK_EXIT`; the attempt is put back as never
  started (its start ref and brief go, its worktree is put back at its start) and started again, never a try;
- stop and recall end it where it runs (`launcher.stop_runs_of` through the driver's recall, then `jam.stop_runs`).
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from . import launcher

RUN_RE = re.compile(r"/runs/(\d+)")
LOG_LINES = 150
LOG_CHARS = 8000
FIX_DONE_MEANS = [
    "The failing jobs named above would pass: run the same check locally when you can, and say which ones you ran.",
    "Only what the failure needs is changed; nothing unrelated is touched or tidied.",
    "No check, test, rule or baseline is weakened, skipped or deleted to make CI green: the pipeline reads your change "
    "before it is pushed and refuses a fix that deletes or skips a test, removes assertions, raises a baseline or makes CI ignore a failure.",
    "Your work is left in this worktree (the pipeline commits, pushes and opens the fix PR); never push or open a PR yourself.",
]


def fix_step(n: int) -> str:
    return f"fix{n}"


def run_id(ci_url: str) -> str:
    m = RUN_RE.search(ci_url or "")
    return m.group(1) if m else ""


def rules_text(rules: list[dict[str, Any]]) -> str:
    if not rules:
        return ""
    lines = ["Rules every build follows (only rules that are on):"]
    lines += [f"{i}. {r.get('title', '')}: {r.get('text', '')}".rstrip(": ") for i, r in enumerate(rules, 1)]
    return "\n".join(lines)


def log_tail(log: str) -> str:
    """The last LOG_LINES lines of a CI log, at most LOG_CHARS characters."""
    tail = "\n".join((log or "").splitlines()[-LOG_LINES:])
    return tail[-LOG_CHARS:]


def fix_brief(item: dict[str, Any], n: int, cap: int, failing: list[str], log: str) -> str:
    """The one fix brief: rules, what went red (PR, attempt, failing jobs, the log tail), then Done means."""
    b = item.get("build") or {}
    pr = b.get("pr") or {}
    ci = b.get("ci") or {}
    head = (f"Fix: CI went red on PR #{pr.get('number', '?')} ({pr.get('url') or 'no url'}) for build "
            f"{item.get('title') or item['id']!r}. This is fix attempt {n} of {cap}; it goes out as its own PR on top of the "
            f"build's branch claude/pv1-{item['id']}.")
    parts = [rules_text(item.get("rules") or []), head,
             "Failing jobs:\n" + ("\n".join(f"- {j}" for j in failing) if failing else "- (none named; read the log)"),
             f"CI run: {ci.get('url') or 'unknown'}",
             REFUSED_BEFORE if any((f.get("state") == REFUSED) for f in (b.get("fixPrs") or [])) else "",
             "Failing log (last lines):\n```\n" + (log_tail(log) or "(the log was not available)") + "\n```",
             "Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(FIX_DONE_MEANS, 1))]
    return "\n\n".join(x for x in parts if x)


def with_library(brief: str, library: str) -> str:
    """A fix brief with Build Studio's Fix Library put before `Done means:` ('' = the brief as it is)."""
    if not library.strip():
        return brief
    part = "Fix Library (failures seen before, each with what fixes it; read it first, a known failure may already have its fix here):\n" + library.strip()
    i = brief.rfind("\n\nDone means:")
    return f"{brief}\n\n{part}" if i < 0 else f"{brief[:i]}\n\n{part}{brief[i:]}"


CONFLICT = "conflict"
BASE = "main"
CONFLICT_DONE_MEANS = [
    f"Every conflict above is resolved by keeping both sides: the build's change and what {BASE} brought in. No conflict "
    "marker (<<<<<<<, >>>>>>>) is left in any file.",
    f"The merge of origin/{BASE} stays in this worktree: never `git merge --abort`, reset or rebase it away; the pipeline "
    "refuses a fix that does not have main merged in.",
    "The build's own checks still pass on the merged code: run the plugin or app tests for the files you resolved, and say which ones you ran.",
    "Only what the conflicts need is changed; nothing unrelated is touched or tidied, and no check, test or baseline is weakened.",
    "Your work is left in this worktree (the pipeline commits the merge, pushes and opens the fix PR); never push or open a PR yourself.",
]


def is_conflict(item: dict[str, Any]) -> bool:
    """The build is in fix-pr because its PR conflicts with main (land reported ci.state = conflict), not for a red CI."""
    return ((item.get("build") or {}).get("ci") or {}).get("state") == CONFLICT


def merge_main(plan: dict[str, Any]) -> dict[str, Any]:
    """Make a conflict fix's worktree (the plan's prepare, once) and merge origin/main into it, leaving any conflicts in
    the files for the fix run. Returns {since: the build's head before the merge, main: the merged main sha,
    conflicted: [files], clean: bool}. Raises RuntimeError when git fails for anything but a conflict."""
    for argv in plan["prepare"]:  # ["git", "-C", <repo>, ...]
        launcher._git(Path(argv[2]), *argv[3:])
    wt = Path(plan["worktree"])
    since = launcher._git(wt, "rev-parse", "HEAD")[0]
    launcher._git(wt, "fetch", "-q", "origin", f"refs/heads/{BASE}:refs/remotes/origin/{BASE}")
    main = launcher._git(wt, "rev-parse", f"origin/{BASE}")[0]
    try:
        launcher._git(wt, "merge", "--no-ff", "--no-edit", "-m", f"Merge {BASE} into claude/pv1-{plan['build']}", f"origin/{BASE}")
        conflicted: list[str] = []
    except RuntimeError:
        conflicted = sorted(launcher._git(wt, "diff", "--name-only", "--diff-filter=U"))
        if not conflicted:
            raise
    return {"since": since, "main": main, "conflicted": conflicted, "clean": not conflicted}


SEALED_DONE_MEANS = [
    f"Every conflict above is resolved by keeping both sides: the build's change and what {BASE} brought in. No conflict "
    "marker (<<<<<<<, >>>>>>>) is left in any file.",
    f"The merge commit of origin/{BASE} stays in the branch: resolve on top of it and commit; never reset, revert or "
    "rebase it away; the pipeline refuses a fix that does not have main merged in.",
    *CONFLICT_DONE_MEANS[2:4],
    "Commit your work on this branch (the pipeline brings it back, then opens the fix PR); never open a PR yourself.",
]


def conflict_brief(item: dict[str, Any], n: int, cap: int, conflicted: list[str], main: str, sealed: bool = False) -> str:
    """The brief of a conflict fix: rules, what conflicts (PR, attempt, the files git could not merge), then Done means.
    `sealed` = the merge was committed with its markers for a build pod (`seal`), not left in progress."""
    pr = (item.get("build") or {}).get("pr") or {}
    how = ("the merge is committed, with the conflict markers still in the files: resolve them and commit on top"
           if sealed else "the merge is in progress")
    head = (f"Fix: PR #{pr.get('number', '?')} ({pr.get('url') or 'no url'}) for build {item.get('title') or item['id']!r} "
            f"conflicts with {BASE}: {BASE} moved while the build ran. This is fix attempt {n} of {cap}; it goes out as its "
            f"own PR on top of the build's branch claude/pv1-{item['id']}. The pipeline has already merged origin/{BASE} "
            f"({main[:8] if main else '?'}) into this worktree; {how}.")
    files = ("Files git could not merge (they hold conflict markers):\n" + "\n".join(f"- {f}" for f in conflicted)) if conflicted else (
        f"Git merged {BASE} in without a conflict this time: check that the build and {BASE} still agree.")
    parts = [rules_text(item.get("rules") or []), head, files,
             "Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(SEALED_DONE_MEANS if sealed else CONFLICT_DONE_MEANS, 1))]
    return "\n\n".join(x for x in parts if x)


# ---- where a fix run goes: the switch (RunPod slots or VPS slots), through the launcher's one place for it -----------

def switch_of(item: dict[str, Any], n: int) -> dict[str, Any] | None:
    """The `switch` a fix run's plan carries: Build Studio's `pipeline.step` runs only a step of the build, so a fix
    run goes as the build's last step (no step of a build in fix-pr is running, so it is free). None for a build
    with no step listed: it runs on the VPS, unasked, as before."""
    ids = [str(s.get("id")) for s in item.get("steps") or [] if launcher.ID_RE.match(str(s.get("id") or ""))]
    if not ids:
        return None
    what = "settle the clash with main" if is_conflict(item) else "fix CI"
    return {"build": str(item["id"]), "step": ids[-1], "title": f"fix {n}: {what} for {item.get('title') or item['id']}"[:200]}


def _merging(wt: Path) -> bool:
    try:
        return bool(launcher._git(wt, "rev-parse", "-q", "--verify", "MERGE_HEAD"))
    except (RuntimeError, IndexError):
        return False


def seal(wt: Path) -> str:
    """Commit a conflict fix's merge in progress as it is (conflict markers and all), so a build pod can start from
    it on GitHub. Returns the merge commit ('' when no merge is in progress)."""
    if not _merging(wt):
        return ""
    launcher._git(wt, "add", "-A")
    launcher._git(wt, "commit", "-q", "--no-verify", "--no-edit")
    return launcher._git(wt, "rev-parse", "HEAD")[0]


def put_back(wt: Path, since: str) -> None:
    """A fix worktree back where its attempt started (the merge in progress or sealed is undone): a fix run that
    waits or came back from a dead pod starts again from there. Only the fix's own worktree and branch are touched."""
    if wt.is_dir() and launcher.SHA_RE.match(since or ""):
        launcher._git(wt, "reset", "-q", "--hard", since)


def _waiting(plan: dict[str, Any], since: str, why: str, code: str) -> dict[str, Any]:
    return {"since": since, "name": plan["name"], "pid": 0, "where": "wait", "waits": why, "code": code}


def start(plan: dict[str, Any], item: dict[str, Any], n: int, cap: int, merged: dict[str, Any] | None = None) -> dict[str, Any]:
    """Start fix attempt n where the switch says (launcher.start_step, the one place), answering as it does
    ({since, name, where: vps | runpod | wait, waits, code}). `merged` = a conflict fix's merge_main answer: on a
    build pod its merge is sealed first (and the brief says so). A wait starts nothing and leaves nothing: no start
    ref, no brief, the worktree where it was. Raises like launcher.start_step."""
    plan.setdefault(launcher.SWITCH, switch_of(item, n))
    if plan.get(launcher.SWITCH) is None:
        plan.pop(launcher.SWITCH, None)
    wt = Path(plan["worktree"])
    since = str((merged or {}).get("since") or "")
    if merged is not None and plan.get(launcher.SWITCH):
        p = launcher.place(plan[launcher.SWITCH]["build"], plan[launcher.SWITCH]["step"]) or {}
        if p.get("waits") and p.get("firm"):
            put_back(wt, since)
            return _waiting(plan, since, str(p.get("why") or "it waits for a slot"), str(p.get("code") or ""))
        if p.get("where") == "runpod" and seal(wt):
            plan["brief"] = conflict_brief(item, n, cap, merged.get("conflicted") or [], str(merged.get("main") or ""), sealed=True)
    try:
        started = launcher.start_step(plan)
    except Exception:
        if merged is not None:
            put_back(wt, since)
        raise
    if started.get("where") == "wait":
        if merged is not None:
            put_back(wt, since)
        return started
    if started.get("where") == "runpod" and merged is not None and _merging(wt):
        # the switch moved to RunPod between the question and the start: the pod has no merge to work on. Its run is
        # ended there and the attempt is put back as never started: it starts again, sealed, on the next pass
        launcher.stop_runs_of(plan[launcher.SWITCH]["build"], [plan[launcher.SWITCH]["step"]])
        back_in_line(plan, since)
        return _waiting(plan, since, "the switch moved to RunPod slots as the fix started; it starts again on the next pass", "moved")
    return started


def is_back(end: dict[str, Any] | None) -> bool:
    """A fix run's end that says it is back in line (its build pod died): not a try, nothing of it is done."""
    return bool(end) and end.get("kind") == "back" and end.get("exit") == launcher.BACK_EXIT


def back_in_line(plan: dict[str, Any], since: str) -> None:
    """Put a fix attempt back as never started: its start ref and brief go and its worktree is put back at its start,
    so `launched` is '' and fix_pr starts it again as the same attempt (never counted as a try)."""
    wt = Path(plan["worktree"])
    for ref in {plan.get("ref") or "", launcher.start_ref(plan["step"])} - {""}:
        try:
            launcher._git(wt, "update-ref", "-d", ref)
        except RuntimeError:
            pass
    Path(plan["briefFile"]).unlink(missing_ok=True)
    put_back(wt, since)


def merged_main(wt: Path, since: str) -> str:
    """The main commit a conflict fix merged in: the merge still in progress (MERGE_HEAD), or the second parent of a
    merge committed since `since`; '' when main is not merged in (the merge was aborted or undone)."""
    try:
        return launcher._git(wt, "rev-parse", "-q", "--verify", "MERGE_HEAD")[0]
    except (RuntimeError, IndexError):
        pass
    for m in launcher._git(wt, "rev-list", "--merges", f"{since}..HEAD"):
        return launcher._git(wt, "rev-parse", f"{m}^2")[0]
    return ""


MARKER_RE = re.compile(r"^(<{7}|>{7})( |$)", re.M)


def unresolved(wt: Path, since: str) -> list[str]:
    """Files changed since `since` that still hold a conflict marker, sorted."""
    out = []
    for f in launcher.changed_files(wt, since):
        p = wt / f
        if p.is_file() and MARKER_RE.search(p.read_text(errors="replace")):
            out.append(f)
    return out


def fix_plan(item: dict[str, Any], n: int) -> dict[str, Any]:
    """What fix attempt n would run (same shape as launcher.launch_plan, step = fix<n>). Raises ValueError for a bad id
    or a model the policy does not allow. The brief is filled in by the caller (fix_brief)."""
    bid = str(item.get("id") or "")
    if not launcher.ID_RE.match(bid) or n < 1:
        raise ValueError("a build id and an attempt number are required")
    model, model_id = launcher.pick_model({}, item)
    r, d = launcher.root(), launcher.data_dir()
    step = fix_step(n)
    wt = d / "worktrees" / f"{bid}-{step}"
    build_branch = f"claude/pv1-{bid}"
    branch = f"{build_branch}-{step}"
    brief_file = d / "briefs" / f"{bid}-{step}.md"
    name = f"pv1-{bid}-{step}"[:launcher.NAME_MAX]
    prepare = [] if wt.exists() else [["git", "-C", str(r), "fetch", "-q", "origin", build_branch],
                                      ["git", "-C", str(r), "worktree", "add", "-b", branch, str(wt), f"origin/{build_branch}"]]
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(brief_file), "--log", f"{name}.log",
            "--", "--model", model_id, *launcher.CLAUDE_ARGS]
    return {"build": bid, "step": step, "ref": fix_ref(bid, n), "attempt": n, "model": model, "modelId": model_id, "branch": branch,
            "base": f"origin/{build_branch}", "worktree": str(wt), "briefFile": str(brief_file), "brief": "", "name": name,
            "prepare": prepare, "argv": argv, "cwd": str(wt)}


def fix_ref(bid: str, n: int) -> str:
    """Where a fix run's start commit is kept: per build. Refs belong to the whole repo, and Pipeline v1 kept it as
    `refs/pv1/fix<n>` for every build, so two builds each on their fix 1 read each other's start commit."""
    return f"refs/pv1/{bid}/{fix_step(n)}"


def launched(plan: dict[str, Any]) -> str:
    """The start commit of this attempt's fix run when it was already launched here, else ''. A fix run Pipeline v1
    started before the switch kept its start under the old name: read only when the build's own is not there."""
    wt = Path(plan["worktree"])
    if not wt.is_dir():
        return ""
    return launcher.started(wt, plan["step"], plan.get("ref") or "") or launcher.started(wt, plan["step"])


# The test guard: a fix that goes green by weakening the checks is refused before it is pushed.
REFUSED = "refused"
REFUSED_BEFORE = ("An earlier fix attempt was refused because it weakened the checks (a test or check deleted or skipped, "
                  "assertions removed, a baseline raised or CI told to ignore a failure). Fix the code the checks found, not the checks.")
TEST_RE = re.compile(r"(^|/)(tests?/|__tests__/|src/test/)|(^|/)(test|tests)\.(py|mjs|mts|js|ts)$|(^|/)test_[^/]*\.py$|_test\.(py|go)$"
                     r"|\.(test|spec)\.[cm]?[jt]sx?$|(^|/)check-[^/]*\.(mjs|mts|js|ts|py)$")
BASELINE_RE = re.compile(r"(^|/)[^/]*baseline[^/]*\.json$")
WORKFLOW_RE = re.compile(r"^\.github/workflows/[^/]+\.ya?ml$")
ASSERT_RE = re.compile(r"\bassert\b|\bassert[A-Z_]\w*\s*\(|\bcheck\s*\(|\bexpect\s*\(|\bok\s*\(|\b(strict)?[Ee]qual\s*\(|\.to[A-Z]\w*\s*\(|\bfail\s*\(")
TESTDEF_RE = re.compile(r"^\s*(async\s+)?def\s+test\w*\s*\(|^\s*(it|test)\s*\(\s*['\"`]|@Test\b")
SKIP_RE = re.compile(r"pytest\.skip|@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bunittest\.skip|\.skip\s*\(|\bx(it|describe|test)\s*\(|@Ignore\b|@Disabled\b"
                     r"|\b(sys|process)\.exit\s*\(\s*0?\s*\)|\bif\s*\(?\s*(False|false|0)\s*\)?\s*:?\s*(\{|$)")
TRIVIAL_RE = re.compile(r"\bassert\s+(True|1)\b|\bcheck\s*\(\s*(True|true|1)\s*,|\bexpect\s*\(\s*(true|1)\s*\)\.toBe\(\s*(true|1)\s*\)|\bok\s*\(\s*(true|1)\s*[,)]")
SOFT_CI_RE = re.compile(r"continue-on-error:\s*true|\|\|\s*true\b|\bif:\s*(false|\$\{\{\s*false\s*\}\})|exit 0\s*$")


def is_test(path: str) -> bool:
    return bool(TEST_RE.search(path))


def _numbers(v: Any, at: str = "") -> dict[str, float]:
    """Every numeric leaf of a JSON value by its path (a list's items by index)."""
    if isinstance(v, bool):
        return {}
    if isinstance(v, (int, float)):
        return {at: float(v)}
    items = v.items() if isinstance(v, dict) else enumerate(v) if isinstance(v, list) else []
    out: dict[str, float] = {}
    for k, x in items:
        out.update(_numbers(x, f"{at}/{k}"))
    return out


def baseline_raised(old: str, new: str) -> list[str]:
    """The counts a ratchet baseline raised (a new key counts as raised from 0); [] when it only went down."""
    try:
        a, b = _numbers(json.loads(old)), _numbers(json.loads(new))
    except ValueError:
        return ["it is no longer valid JSON"]
    return [f"{k or '/'} {a.get(k, 0):g} -> {v:g}" for k, v in b.items() if v > a.get(k, 0)]


def _hunks(wt: Path, since: str, path: str) -> tuple[list[str], list[str]]:
    """(removed, added) lines of one file between the start ref and the worktree."""
    lines = launcher._git(wt, "diff", "-U0", "--no-color", since, "--", path)
    rem = [x[1:] for x in lines if x.startswith("-") and not x.startswith("---")]
    add = [x[1:] for x in lines if x.startswith("+") and not x.startswith("+++")]
    return rem, add


def test_findings(rem: list[str], add: list[str]) -> list[str]:
    """What a diff of one test file takes away: assertions or test functions (net), skips and always-true assertions added."""
    out = []
    def n(rx: re.Pattern, xs: list[str]) -> int:
        return sum(1 for x in xs if rx.search(x) and not x.lstrip().startswith(("#", "//")))
    if (d := n(ASSERT_RE, rem) - n(ASSERT_RE, add)) > 0:
        out.append(f"removes {d} assertion{'' if d == 1 else 's'}")
    if (d := n(TESTDEF_RE, rem) - n(TESTDEF_RE, add)) > 0:
        out.append(f"removes {d} test{'' if d == 1 else 's'}")
    if (d := n(SKIP_RE, add) - n(SKIP_RE, rem)) > 0:
        out.append(f"adds {d} skip{'' if d == 1 else 's'} or early exit{'' if d == 1 else 's'}")
    if (d := n(TRIVIAL_RE, add) - n(TRIVIAL_RE, rem)) > 0:
        out.append(f"adds {d} always-true assertion{'' if d == 1 else 's'}")
    return out


def weakened(wt: Path, since: str, theirs: str = "") -> list[str]:
    """Every way the fix since `since` (committed or not) weakens the checks, one plain line each; [] = none. With
    `theirs` (a conflict fix: the main commit it merged in), a file that ends up exactly as main has it is main's own
    change, never the fix's: it is skipped."""
    if not launcher.SHA_RE.match(since or ""):
        raise ValueError("since must be a commit sha")
    mine = set(launcher._git(wt, "diff", "--name-only", theirs)) if theirs else None
    out: list[str] = []
    for line in launcher._git(wt, "diff", "--name-status", "-M", since):
        parts = line.split("\t")
        kind, old, new = parts[0][:1], parts[1], parts[-1]
        if mine is not None and old not in mine and new not in mine:
            continue
        if kind == "D" and (is_test(old) or BASELINE_RE.search(old)):
            out.append(f"{old}: deleted")
        elif kind == "R" and is_test(old) and not is_test(new):
            out.append(f"{old}: moved out of the tests (to {new})")
        elif kind == "R" and BASELINE_RE.search(old) and not BASELINE_RE.search(new):
            out.append(f"{old}: baseline renamed away (to {new})")
        if kind not in ("M", "R"):
            continue
        if BASELINE_RE.search(new):
            raised = baseline_raised("\n".join(launcher._git(wt, "show", f"{since}:{old}")), (wt / new).read_text())
            if raised:
                out.append(f"{new}: baseline raised ({', '.join(raised[:5])}{', …' if len(raised) > 5 else ''})")
        elif is_test(new) or WORKFLOW_RE.search(new):
            rem, add = _hunks(wt, since, new)
            found = test_findings(rem, add) if is_test(new) else []
            if WORKFLOW_RE.search(new) and (d := sum(1 for x in add if SOFT_CI_RE.search(x)) - sum(1 for x in rem if SOFT_CI_RE.search(x))) > 0:
                found.append(f"tells CI to ignore a failure ({d} line{'' if d == 1 else 's'})")
            out += [f"{new}: {f}" for f in found]
    return out


def guard_note(n: int, found: list[str]) -> str:
    return (f"fix {n} refused: it weakens the checks to go green ({'; '.join(found)}). Nothing was pushed; its worktree is "
            f"kept for a look and the next attempt is told why")[:400]
