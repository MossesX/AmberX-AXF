"""The end of a build: quick checks before the PR, the tests once at the end on GitHub, kept results, red tests sent
to the right step's fix, and landing only when every check is green (build p-a22af5e9, Dec 31 2026).

Brett, Dec 31 2026: the pipeline stops waiting around. This module is the part that takes a finished build (or the
finished parts of one) through the PR, the checks, the fixes and the landing. It is built on the pieces earlier steps
made, and calls each only through its own functions:

- host/precheck.py `run`           the quick checks (rules, notes, names, plugin check) on our server, under a minute,
                                   with a missing marker or a list to make again put right and committed by itself;
- host/red_blame.py                `red_tests`, `reads`, `blame`, `fix_brief`: which step's files a red test reads, and
                                   the fix run's text with that step's change and text;
- host/test_cache.py               `key`, `get`, `put`, `run_or_kept`: a result is kept by what went into it;
- scripts/ci/checks_select.py      the command `python3 scripts/ci/checks_select.py --changed <file> [--red <names>]`
                                   (which checks run again after a fix) and `needed_green` (every check green, by a
                                   kept result or a new one).

What it does, in the order a build meets it:

1. **Parts go out early** (`push_parts`). When the put-together stage says parts are ready, they are pushed and a
   draft PR is opened (once; a PR already there is kept) and the checks are started on them. Nothing waits for the
   checks: the call returns at once, so the other steps are never held up.
2. **Quick checks before the PR** (`quick_before_pr`). When every step is done, precheck.run runs on the build's
   worktree. What it puts right by itself (seven lines of notes without a marker, a list to make again) is committed
   there and costs no second round. What is left red goes to one fix run on the build's own branch before the PR is
   opened, then only those checks run again. Still red: the PR is opened anyway and CI says so (no check is skipped).
3. **The tests run once, at the end, on GitHub** (`open_ready`): the build's branch is pushed, the PR made ready and
   the checks started. Nothing here runs the whole set on our server.
4. **Reading the end** (`at_end`). A check's result is kept by what it reads (test_cache: the check's name and the
   content of every file it reads). A check whose kept result's key still matches counts and is not run again.
   All green (needed_green over every check): the build may land. Red: red_blame names the step whose files each red
   test reads, and the fix run (`fix`) gets that step's change and text with the red output, so nobody has to search.
5. **A fix is checked once, on the build's branch** (`fix_and_recheck`): the fix run commits onto the build's branch
   (never a fix PR of its own), the changed files go to checks_select with the red names, the branch is pushed and the
   checks started once; the checks checks_select keeps hold their result as long as nothing they read changed.
6. **Landing** (`land`) asks needed_green over every check, by a kept result or a new one. One red check, or a check
   with no result at all, and it does not land. No check is dropped or made weaker by any of this.

GitHub and the fix run are hands handed in (`GitHub` here for the real one, a stand-in in host/test_drive.py): every
GitHub call goes through host/prci.py's runner (git and gh only, argv lists, GitHubTrouble on trouble); the fix run is
the caller's (the driver starts it through host/fixer.py on the build's worktree). Nothing here writes Build Studio's
store, a JSON file or the console: the state it hands back (`kept`, the fix count) is the caller's to report.
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterable

from . import precheck, prci, red_blame, test_cache

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]                           # apps/devconsole/plugins/pipeline/host -> the checkout
SELECT = "scripts/ci/checks_select.py"
FIX_BEFORE_PR = 1                                # fix runs for what the quick checks leave red, before the PR
FIX_CAP = 3                                      # fix rounds at the end before the build is handed back as failed


# ------------------------------------------------------------------------------------------------------ checks_select

def _select_module(repo_root: str | Path = REPO):
    """scripts/ci/checks_select.py as a module (for needed_green and the list of every check)."""
    name = "axf_ci_checks_select"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, Path(repo_root) / SELECT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def every_check(repo_root: str | Path = REPO) -> list[str]:
    """Every check CI has (the table's and the workflow's): what landing asks to be green."""
    return list(_select_module(repo_root).select(None)["run"])


def select_again(changed: Iterable[str], red: Iterable[str], repo_root: str | Path = REPO) -> dict[str, Any]:
    """Which checks run again after a fix: the command `checks_select.py --changed <file> --red <names>`."""
    fd, path = tempfile.mkstemp(prefix="axf-changed-", suffix=".txt")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("\n".join(changed) + "\n")
        argv = [sys.executable, str(Path(repo_root) / SELECT), "--changed", path]
        red = [r for r in red if r]
        if red:
            argv += ["--red", ",".join(red)]
        out = subprocess.run(argv, cwd=repo_root, capture_output=True, text=True, timeout=60)
        if out.returncode != 0:
            raise RuntimeError(f"checks_select failed: {(out.stderr or out.stdout).strip()[:300]}")
        return json.loads(out.stdout)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def needed_green(all_checks: Iterable[str], kept: dict[str, Any], ran: dict[str, Any], repo_root: str | Path = REPO) -> bool:
    return bool(_select_module(repo_root).needed_green(list(all_checks), kept or {}, ran or {}))


def _green(v: Any) -> bool:
    return bool(_select_module()._green(v))


# --------------------------------------------------------------------------------------------------------- kept results

def check_reads(repo_root: str | Path = REPO) -> Callable[[str], list[str]]:
    """What a check reads, as files of the checkout: the table's patterns matched against `git ls-files`. A check whose
    patterns are not known reads every file (so its result is kept only while nothing at all has changed)."""
    cs = _select_module(repo_root)
    table = cs.load_table()
    try:
        files = subprocess.run(["git", "ls-files"], cwd=repo_root, capture_output=True, text=True, timeout=60).stdout.splitlines()
    except (OSError, subprocess.SubprocessError):
        files = []

    def reads_of(name: str) -> list[str]:
        pats = table.get(name)
        if pats is None:
            return files
        return [f for f in files if cs.reads_path(f, pats)]
    return reads_of


def kept_results(checks: Iterable[str], reads_of: Callable[[str], list[str]], repo_root: str | Path,
                 folder: Path | None = None) -> dict[str, dict]:
    """The kept result of every check whose key (what it reads, now) has one."""
    out = {}
    for name in checks:
        got = test_cache.get(test_cache.key(name, reads_of(name), repo_root), folder)
        if got is not None:
            out[name] = got
    return out


def keep(results: dict[str, dict], reads_of: Callable[[str], list[str]], repo_root: str | Path, folder: Path | None = None) -> None:
    """Keep each new green or red result under what it read (test_cache.put refuses anything else)."""
    for name, res in results.items():
        test_cache.put(test_cache.key(name, reads_of(name), repo_root), res, folder)


def result_of(name: str, reads_of: Callable[[str], list[str]], repo_root: str | Path, run: Callable[[], dict],
              folder: Path | None = None) -> dict:
    """One check: its kept result when nothing it reads changed, else run() (test_cache.run_or_kept)."""
    return test_cache.run_or_kept(name, reads_of(name), repo_root, run, folder=folder)


# ------------------------------------------------------------------------------------------------------- red -> a step

def blame_reds(output: str, steps: list[dict], changed_by_step: dict[str, list[str]], diffs: dict[str, str],
               repo_root: str | Path = REPO, reads_of: Callable[[str], list[str]] | None = None,
               red_names: Iterable[str] = ()) -> list[dict[str, Any]]:
    """For each step a red test points at: {step, tests, says, brief}. A red test no step's files are read by is
    grouped under step None (the fix starts from the test). Checks red with no test named still get a brief."""
    red = red_blame.red_tests(output)
    named = {r.get("check") for r in red if r.get("check")}
    for n in red_names:
        if n and n not in named and not any(r.get("file") for r in red):
            red.append({"file": "", "names": [], "check": n})
    found = red_blame.blame(red, steps, changed_by_step, repo_root=repo_root, reads_of=reads_of)
    by_id = {str(s.get("id")): s for s in steps}
    groups: dict[Any, dict[str, Any]] = {}
    for f in found:
        g = groups.setdefault(f["step"], {"step": f["step"], "tests": [], "says": [], "parts": []})
        g["tests"].append(f["test"] or f["check"])
        g["says"].append(f["says"])
        st = by_id.get(f["step"]) if f["step"] else None
        g["parts"].append(red_blame.fix_brief(f, st, diffs.get(f["step"] or "", ""), output))
    out = []
    for g in groups.values():
        out.append({"step": g["step"], "tests": g["tests"], "says": g["says"], "brief": "\n\n".join(g.pop("parts"))})
    return out


# ----------------------------------------------------------------------------------------------------------- GitHub

class GitHub:
    """The real hands on GitHub, through prci's runner (git and gh only). Every method returns at once: nothing here
    waits for a check to finish."""

    def push(self, worktree: Path, branch: str) -> str:
        prci._run(["git", "push", "-q", "-u", "origin", f"HEAD:refs/heads/{branch}"], worktree)
        return prci._run(["git", "rev-parse", "HEAD"], worktree)

    def open_pr(self, item: dict, worktree: Path, branch: str, draft: bool) -> dict:
        pr = (item.get("build") or {}).get("pr") or item.get("pr") or {}
        known = (pr["number"], pr.get("url") or "") if isinstance(pr.get("number"), int) else prci.find_pr(branch, prci.BASE, worktree)
        if known:   # one PR per build: the one there is kept, and whether it is a draft is read, never assumed
            view = json.loads(prci._run([prci.gh(), "pr", "view", str(known[0]), "--json", "isDraft"], worktree) or "{}")
            return {"number": known[0], "url": known[1], "draft": bool(view.get("isDraft")), "created": False}
        body = Path(tempfile.mkdtemp(prefix="axf-pr-")) / "body.md"
        body.write_text(prci.pr_body(item))
        title = (item.get("title") or item["id"]).strip()[:120]
        url = prci._run([prci.gh(), "pr", "create", "--base", prci.BASE, "--head", branch, "--title", title,
                         "--body-file", str(body), *(["--draft"] if draft else [])], worktree)
        m = prci.PR_RE.search(url)
        return {"number": int(m.group(1)) if m else None, "url": url, "draft": draft, "created": True}

    def ready(self, number: int, worktree: Path) -> None:
        prci._run([prci.gh(), "pr", "ready", str(number)], worktree)

    def start_checks(self, branch: str, head: str, worktree: Path, only: list[str] | None = None) -> None:
        # android.yml takes no list of checks: ci-scope runs what the change reaches; `only` is what drive.py counts as
        # new, everything else keeps its kept result while nothing it reads changed
        prci.dispatch(branch, worktree)

    def results(self, branch: str, head: str, worktree: Path) -> dict:
        """{state: waiting | done, checks: {name: {state: pass | fail, out}}, output}."""
        st = prci.ci_state(branch, head, worktree)
        if st["state"] == "waiting":
            return {"state": "waiting", "note": st.get("note", "")}
        jobs = json.loads(prci._run([prci.gh(), "run", "view", str(st["run"]), "--json", "jobs"], worktree) or "{}").get("jobs") or []
        checks = {}
        for j in jobs:
            for s in j.get("steps") or []:
                c = s.get("conclusion")
                if c in ("success", "failure", "cancelled", "timed_out"):
                    name = s.get("name") or ""
                    if name.startswith("Run "):
                        name = f"{j.get('name')}: {name[4:]}"
                    checks[name] = {"state": "pass" if c == "success" else "fail", "out": ""}
        output = prci.failed_log(str(st["run"]), worktree) if st["state"] == "red" else ""
        return {"state": "done", "checks": checks, "output": output, "run": st.get("run")}

    def changed(self, worktree: Path, since: str) -> list[str]:
        return [x for x in prci._run(["git", "diff", "--name-only", f"{since}..HEAD"], worktree).splitlines() if x]

    def head(self, worktree: Path) -> str:
        return prci._run(["git", "rev-parse", "HEAD"], worktree)

    def merge(self, item: dict, number: int, head: str, worktree: Path) -> dict:
        return prci.land(item, number, head, worktree)


def branch_of(item: dict) -> str:
    return f"claude/pv1-{item['id']}"


# ------------------------------------------------------------------------------------------------------------ the end

def push_parts(item: dict, worktree: Path, gh: Any, parts_ready: bool) -> dict[str, Any]:
    """The put-together stage says parts are ready: push them, open a draft PR once, start the checks. Returns at once."""
    if not parts_ready:
        return {"pushed": False, "note": "no part ready yet"}
    branch = branch_of(item)
    head = gh.push(worktree, branch)
    pr = gh.open_pr(item, worktree, branch, draft=True)
    gh.start_checks(branch, head, worktree)
    return {"pushed": True, "head": head, "pr": pr, "note": f"parts pushed ({head[:8]}), draft PR #{pr.get('number')}, checks started"}


def quick_before_pr(item: dict, worktree: Path, fix: Callable[..., dict], run: Callable[..., dict] | None = None,
                    checks: list[dict] | None = None, limit: float = precheck.LIMIT) -> dict[str, Any]:
    """precheck.run on the build's worktree; what it leaves red gets one fix run on the build's branch, then only those
    checks run again. {ok, fixed, left, fixRuns, rounds, rerun}."""
    run = run or precheck.run
    r = run(worktree, limit, checks)
    out = {"ok": r["ok"], "fixed": list(r.get("fixed") or []), "left": list(r.get("left") or []), "fixRuns": 0,
           "rounds": 1, "rerun": list(r.get("rerun") or [])}
    while not out["ok"] and out["fixRuns"] < FIX_BEFORE_PR:
        left_ids = [x["check"] for x in out["left"]]
        brief = ("# Fix the quick checks before the PR\n\nThese quick checks are red on the build's worktree and could not "
                 "be put right by themselves. Fix the code, never the checks.\n\n"
                 + "\n\n".join(f"## {x['check']}\n```\n{(x.get('out') or '')[-6000:]}\n```" for x in out["left"]))
        fix(item, worktree, brief, kind="precheck", checks=left_ids)
        out["fixRuns"] += 1
        pool = checks if checks is not None else precheck.quick_checks(worktree)
        again = run(worktree, limit, [c for c in pool if c["id"] in left_ids])
        out["rounds"] += 1
        out["rerun"] += [c for c in left_ids if c not in out["rerun"]]
        out["fixed"] += [x for x in again.get("fixed") or [] if x not in out["fixed"]]
        out["left"] = list(again.get("left") or [])
        out["ok"] = not out["left"]
    return out


def open_ready(item: dict, worktree: Path, gh: Any) -> dict[str, Any]:
    """Every step done and the quick checks run: push the build, open the PR (or make the draft ready), start the
    checks once. Returns at once."""
    branch = branch_of(item)
    head = gh.push(worktree, branch)
    pr = gh.open_pr(item, worktree, branch, draft=False)
    if pr.get("draft") and isinstance(pr.get("number"), int):
        gh.ready(pr["number"], worktree)
        pr = {**pr, "draft": False}
    gh.start_checks(branch, head, worktree)
    return {"head": head, "pr": pr, "note": f"PR #{pr.get('number')} ready, checks started on {head[:8]}"}


def at_end(item: dict, worktree: Path, gh: Any, *, steps: list[dict], changed_by_step: dict[str, list[str]],
           diffs: dict[str, str], all_checks: list[str], reads_of: Callable[[str], list[str]],
           repo_root: str | Path, head: str, folder: Path | None = None,
           test_reads: Callable[[str], list[str]] | None = None) -> dict[str, Any]:
    """Read the checks at the end. {state: waiting | green | red | incomplete, ran, kept, red, missing, blame}. New results are kept under
    what they read; a check that did not run counts by its kept result while nothing it reads changed."""
    got = gh.results(branch_of(item), head, worktree)
    if got.get("state") != "done":
        return {"state": "waiting", "note": got.get("note", "")}
    ran = {k: v for k, v in (got.get("checks") or {}).items()}
    keep(ran, reads_of, repo_root, folder)
    kept = kept_results([c for c in all_checks if c not in ran], reads_of, repo_root, folder)
    if needed_green(all_checks, kept, ran, repo_root):
        return {"state": "green", "ran": ran, "kept": kept, "red": [], "blame": []}
    red = sorted(n for n, v in ran.items() if not _green(v))
    missing = [n for n in all_checks if n not in ran and n not in kept]
    if not red:   # nothing red, but some check has no result yet: it has to run, it is never counted green
        return {"state": "incomplete", "ran": ran, "kept": kept, "red": [], "missing": missing, "blame": []}
    output = (got.get("output") or "") + "".join(f"\n{v.get('out')}" for v in ran.values() if isinstance(v, dict) and v.get("out"))
    found = blame_reds(output, steps, changed_by_step, diffs, repo_root, reads_of=test_reads, red_names=red)
    return {"state": "red", "ran": ran, "kept": kept, "red": red, "missing": missing, "blame": found}


def fix_and_recheck(item: dict, worktree: Path, gh: Any, fix: Callable[..., dict], end: dict[str, Any], *,
                    repo_root: str | Path, fixes: int = 0) -> dict[str, Any]:
    """Red at the end: one fix run per blamed step, committed onto the build's branch (no fix PR), then the red checks
    and the ones the fix touches run again once, on the build's branch. {state: fixing | failed, rerun, keep, fixes}."""
    if fixes >= FIX_CAP:
        return {"state": "failed", "fixes": fixes, "note": f"still red after {fixes} fix rounds: {', '.join(end['red'][:6])}"}
    since = gh.head(worktree)
    for b in end["blame"]:
        fix(item, worktree, b["brief"], kind="end", step=b["step"], tests=b["tests"])
    changed = gh.changed(worktree, since)
    pick = select_again(changed, end["red"], repo_root)
    branch = branch_of(item)
    head = gh.push(worktree, branch)
    gh.start_checks(branch, head, worktree, only=pick["run"])
    return {"state": "fixing", "head": head, "changed": changed, "rerun": pick["run"], "keep": pick["keep"],
            "fixes": fixes + 1, "says": [s for b in end["blame"] for s in b["says"]]}


def land(item: dict, worktree: Path, gh: Any, *, number: int, head: str, all_checks: list[str],
         kept: dict[str, Any], ran: dict[str, Any], repo_root: str | Path = REPO) -> dict[str, Any]:
    """Merge only when needed_green says every check is green, by a kept result or a new one."""
    if not needed_green(all_checks, kept, ran, repo_root):
        red = [n for n in all_checks if not _green(ran.get(n, kept.get(n)))]
        return {"landed": False, "red": red, "note": f"not landed: {len(red)} check(s) not green ({', '.join(red[:6])})"}
    r = gh.merge(item, number, head, worktree)
    return {"landed": True, **r}
