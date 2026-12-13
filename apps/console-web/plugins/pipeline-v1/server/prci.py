"""Pipeline v1's PR and CI watch: open one PR for a build whose steps are all done, and read its CI.

`open_pr(item, worktree)` runs, in the build's own worktree (branch `claude/pv1-<build id>`):

- commit what the steps left uncommitted (`git add -A`, one commit named after the build), never anything else;
- refuse when the branch has nothing on top of `origin/main` (no empty PRs);
- `git push -u origin <branch>` (never a force push);
- `gh pr create` once (a build that already has a PR keeps it: the push updates it);
- `gh workflow run android.yml --ref <branch>` once, because a push made with the GitHub App's token starts no
  pull_request run (a failed dispatch is said in the note, not fatal).

`ci_state(branch, head)` reads the latest `android.yml` run on the branch (`gh run list`): `waiting` when there is none
yet, it is for an older commit or still running; `green`; or `red` with the failing jobs (`gh run view --json jobs`).

Every command is an argv list (never a shell): `git` and `gh` only. `AXF_PIPELINE_GH` points `gh` at another program
(tests use a stub). `gh` uses its own login or `GH_TOKEN` from the environment (the GitHub App broker,
framework/cli/github-token.mjs, sets it on the host); no token is ever written here.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

WORKFLOW = "android.yml"
BASE = "main"
PR_RE = re.compile(r"/pull/(\d+)\s*$")
RED = {"failure", "cancelled", "timed_out", "startup_failure", "action_required"}


def gh() -> str:
    return os.environ.get("AXF_PIPELINE_GH") or "gh"


def _run(argv: list[str], cwd: Path, timeout: int = 120) -> str:
    if argv[0] not in ("git", gh()):
        raise RuntimeError(f"pipeline-v1 runs only git and gh, not {argv[0]}")
    out = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if out.returncode != 0:
        raise RuntimeError(f"{' '.join(argv[:3])} failed: {(out.stderr or out.stdout).strip()[:300]}")
    return out.stdout.strip()


def pr_body(item: dict[str, Any]) -> str:
    lines = [f"Build `{item['id']}` from Build Studio, built by the pipeline-v1 adapter (one headless run per step).", "", "## Steps", ""]
    for n, s in enumerate(item.get("steps") or [], 1):
        res = (s.get("result") or "").replace("\n", " ")[:200]
        lines.append(f"{n}. {s.get('title') or s.get('text') or s.get('id')}" + (f": {res}" if res else ""))
    lines += ["", "🤖 Generated with [Claude Code](https://claude.com/claude-code)", ""]
    return "\n".join(lines)


def open_pr(item: dict[str, Any], worktree: Path, body_file: Path) -> dict[str, Any]:
    """Commit, push, open (or keep) the PR, dispatch CI once. Returns {branch, number, url, created, committed,
    dispatched, note}. Raises ValueError when there is nothing to open a PR for, RuntimeError when a command fails."""
    branch = f"claude/pv1-{item['id']}"
    title = (item.get("title") or item["id"]).strip()[:120]
    committed = False
    if _run(["git", "status", "--porcelain"], worktree):
        _run(["git", "add", "-A"], worktree)
        _run(["git", "commit", "-q", "-m", title], worktree)
        committed = True
    _run(["git", "fetch", "-q", "origin", BASE], worktree)
    ahead = int(_run(["git", "rev-list", "--count", f"origin/{BASE}..HEAD"], worktree) or 0)
    if ahead == 0:
        raise ValueError(f"{item['id']} has nothing on top of {BASE}: no PR to open")
    _run(["git", "push", "-q", "-u", "origin", f"HEAD:refs/heads/{branch}"], worktree)
    pr = (item.get("build") or {}).get("pr") or {}
    created = False
    if isinstance(pr.get("number"), int):
        number, url = pr["number"], pr.get("url") or ""
    else:
        body_file.parent.mkdir(parents=True, exist_ok=True)
        body_file.write_text(pr_body(item))
        url = _run([gh(), "pr", "create", "--head", branch, "--base", BASE, "--title", title, "--body-file", str(body_file)], worktree).splitlines()[-1].strip()
        m = PR_RE.search(url)
        if not m:
            raise RuntimeError(f"gh pr create answered no PR url: {url[:200]}")
        number, created = int(m.group(1)), True
    try:
        _run([gh(), "workflow", "run", WORKFLOW, "--ref", branch], worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    note = (f"PR #{number} {'opened' if created else 'updated'} ({ahead} commit{'' if ahead == 1 else 's'} on {branch}); "
            + ("CI dispatched" if dispatched else "CI dispatch failed, check-ci waits for a run"))
    return {"branch": branch, "number": number, "url": url, "created": created, "committed": committed, "dispatched": dispatched, "note": note}


def tester_pr_body(item: dict[str, Any], note: str) -> str:
    lines = [f"Build `{item['id']}` from Build Studio's Tester lane, built by a Pipeline v1 Tester run (one headless run per step).", "",
             f"Tester run: {note}", "", "A Tester run opens this PR and never merges or lands it.", "", "## Steps", ""]
    lines += [f"{n}. {s.get('title') or s.get('text') or s.get('id')}" for n, s in enumerate(item.get("steps") or [], 1)]
    lines += ["", "🤖 Generated with [Claude Code](https://claude.com/claude-code)", ""]
    return "\n".join(lines)


def open_tester_pr(item: dict[str, Any], worktree: Path, body_file: Path, note: str = "") -> dict[str, Any]:
    """A passed Tester run's PR (PIPELINE.md 2c: it may open PRs, never merge or land them): commit what is left, push
    `claude/pv1t-<id>` (never a force push), `gh pr create --base main` once, dispatch CI once. Returns {branch, number,
    url, dispatched, note}. Raises ValueError when nothing is on top of main, RuntimeError when a command fails."""
    branch = f"claude/pv1t-{item['id']}"
    title = f"Tester: {(item.get('title') or item['id']).strip()}"[:120]
    if _run(["git", "status", "--porcelain"], worktree):
        _run(["git", "add", "-A"], worktree)
        _run(["git", "commit", "-q", "-m", title], worktree)
    _run(["git", "fetch", "-q", "origin", BASE], worktree)
    ahead = int(_run(["git", "rev-list", "--count", f"origin/{BASE}..HEAD"], worktree) or 0)
    if ahead == 0:
        raise ValueError(f"{item['id']}'s Tester run left nothing on top of {BASE}: no PR to open")
    _run(["git", "push", "-q", "-u", "origin", f"HEAD:refs/heads/{branch}"], worktree)
    body_file.parent.mkdir(parents=True, exist_ok=True)
    body_file.write_text(tester_pr_body(item, note))
    url = _run([gh(), "pr", "create", "--head", branch, "--base", BASE, "--title", title, "--body-file", str(body_file)], worktree).splitlines()[-1].strip()
    m = PR_RE.search(url)
    if not m:
        raise RuntimeError(f"gh pr create answered no PR url: {url[:200]}")
    try:
        _run([gh(), "workflow", "run", WORKFLOW, "--ref", branch], worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    number = int(m.group(1))
    return {"branch": branch, "number": number, "url": url, "dispatched": dispatched,
            "note": f"PR #{number} opened ({ahead} commit{'' if ahead == 1 else 's'} on {branch}); " + ("CI dispatched" if dispatched else "CI dispatch failed")}


def ci_state(branch: str, head: str, cwd: Path) -> dict[str, Any]:
    """{state: waiting | green | red, url?, run?, failing?: [job names], note}."""
    raw = _run([gh(), "run", "list", "--branch", branch, "--workflow", WORKFLOW, "--limit", "1",
                "--json", "databaseId,status,conclusion,url,headSha"], cwd)
    runs = json.loads(raw or "[]")
    if not runs:
        return {"state": "waiting", "note": f"no {WORKFLOW} run on {branch} yet"}
    r = runs[0]
    if head and r.get("headSha") and r["headSha"] != head:
        return {"state": "waiting", "url": r.get("url"), "note": f"the latest run is for an older commit ({r['headSha'][:8]}, head {head[:8]})"}
    if r.get("status") != "completed":
        return {"state": "waiting", "url": r.get("url"), "run": r.get("databaseId"), "note": f"CI {r.get('status') or 'queued'}"}
    if r.get("conclusion") == "success":
        return {"state": "green", "url": r.get("url"), "run": r.get("databaseId"), "note": "CI green"}
    failing = failing_jobs(str(r.get("databaseId")), cwd)
    return {"state": "red", "url": r.get("url"), "run": r.get("databaseId"), "failing": failing,
            "note": f"CI red ({r.get('conclusion')}): " + (", ".join(failing[:8]) or "no failing job named")}


def failing_jobs(run: str, cwd: Path) -> list[str]:
    """The names of a run's jobs that ended red."""
    jobs = json.loads(_run([gh(), "run", "view", str(run), "--json", "jobs"], cwd) or "{}").get("jobs") or []
    return [j.get("name", "?") for j in jobs if j.get("conclusion") in RED]


def failed_log(run: str, cwd: Path) -> str:
    """The failing steps' log of a run (`gh run view --log-failed`); the fixer keeps only its tail."""
    return _run([gh(), "run", "view", str(run), "--log-failed"], cwd, timeout=180)


def open_fix_pr(item: dict[str, Any], n: int, worktree: Path, since: str, body_file: Path) -> dict[str, Any]:
    """Open fix attempt n's own PR, stacked on the build's branch: commit what the fix run left (if anything), push
    `claude/pv1-<id>-fix<n>` (never a force push), `gh pr create --base claude/pv1-<id>`, dispatch CI once on it.
    Returns {branch, base, number, url, touches, committed, dispatched, note}. Raises ValueError when the run changed
    nothing since `since` (the attempt is abandoned), RuntimeError when a command fails."""
    base = f"claude/pv1-{item['id']}"
    branch = f"{base}-fix{n}"
    pr = (item.get("build") or {}).get("pr") or {}
    title = f"Fix CI {n}: {(item.get('title') or item['id']).strip()}"[:120]
    committed = False
    if _run(["git", "status", "--porcelain"], worktree):
        _run(["git", "add", "-A"], worktree)
        _run(["git", "commit", "-q", "-m", title], worktree)
        committed = True
    ahead = int(_run(["git", "rev-list", "--count", f"{since}..HEAD"], worktree) or 0)
    if ahead == 0:
        raise ValueError(f"fix {n} changed nothing")
    touches = sorted({x for x in _run(["git", "diff", "--name-only", since, "HEAD"], worktree).splitlines() if x.strip()})
    _run(["git", "push", "-q", "-u", "origin", f"HEAD:refs/heads/{branch}"], worktree)
    body_file.parent.mkdir(parents=True, exist_ok=True)
    body_file.write_text("\n".join([
        f"Fix attempt {n} for build `{item['id']}` (PR #{pr.get('number', '?')}), made by the pipeline-v1 adapter after CI went red.",
        f"Stacked on `{base}`; merging it updates the build's PR.", "", "## Files", "", *[f"- `{f}`" for f in touches], "",
        "🤖 Generated with [Claude Code](https://claude.com/claude-code)", ""]))
    url = _run([gh(), "pr", "create", "--head", branch, "--base", base, "--title", title, "--body-file", str(body_file)], worktree).splitlines()[-1].strip()
    m = PR_RE.search(url)
    if not m:
        raise RuntimeError(f"gh pr create answered no PR url: {url[:200]}")
    try:
        _run([gh(), "workflow", "run", WORKFLOW, "--ref", branch], worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    number = int(m.group(1))
    note = (f"fix {n}: PR #{number} opened on {branch} (stacked on {base}, {len(touches)} file{'' if len(touches) == 1 else 's'}); "
            + ("CI dispatched" if dispatched else "CI dispatch failed, check-ci waits for a run"))
    return {"branch": branch, "base": base, "number": number, "url": url, "touches": touches, "committed": committed,
            "dispatched": dispatched, "note": note}


def merge_fix(item: dict[str, Any], n: int, fx: dict[str, Any], worktree: Path) -> dict[str, Any]:
    """Merge fix attempt n's green PR into the build's branch, then bring the build's worktree up to it: `gh pr view`
    first (its base must be the build's branch; one already merged is not merged twice), `gh pr merge <n> --merge`
    (never --admin, never squash or rebase: the fix's commits stay as they are), `git fetch` + `git merge --ff-only`
    in the build's worktree (it never moves sideways), CI dispatched once on the build's branch for the new head.
    Returns {number, branch, sha, alreadyMerged, dispatched, note}. Raises ValueError when the PR isn't the build's
    fix PR, RuntimeError when a command fails (nothing is reported then)."""
    branch = f"claude/pv1-{item['id']}"
    number = fx["number"]
    view = json.loads(_run([gh(), "pr", "view", str(number), "--json", "state,baseRefName,headRefName"], worktree) or "{}")
    if view.get("baseRefName") != branch or view.get("headRefName") != f"{branch}-fix{n}":
        raise ValueError(f"PR #{number} is not fix {n} of {branch} (base {view.get('baseRefName')!r}, head {view.get('headRefName')!r})")
    state = str(view.get("state") or "").upper()
    if state not in ("OPEN", "MERGED"):
        raise ValueError(f"PR #{number} is {state.lower() or 'in no known state'}: nothing to merge")
    already = state == "MERGED"
    if not already:
        _run([gh(), "pr", "merge", str(number), "--merge"], worktree)
    _run(["git", "fetch", "-q", "origin", f"refs/heads/{branch}:refs/remotes/origin/{branch}"], worktree)
    _run(["git", "merge", "-q", "--ff-only", f"origin/{branch}"], worktree)
    sha = _run(["git", "rev-parse", "HEAD"], worktree)
    try:
        _run([gh(), "workflow", "run", WORKFLOW, "--ref", branch], worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    note = (f"fix PR #{number} {'was already merged' if already else 'merged'} into {branch} (head {sha[:8]}); "
            + ("CI dispatched" if dispatched else "CI dispatch failed, check-ci waits for a run"))
    return {"number": number, "branch": branch, "sha": sha, "alreadyMerged": already, "dispatched": dispatched, "note": note}


def land(item: dict[str, Any], number: int, head: str, cwd: Path) -> dict[str, Any]:
    """Merge a built build's PR into main: `gh pr view` first (its base must be main and its head the build's branch at
    the commit whose CI went green; one already merged is not merged twice), then `gh pr merge <n> --merge
    --match-head-commit <head>` (never --admin, squash, rebase or force: a PR that moved since CI ran is refused by
    GitHub), then `gh pr view` again for the merge commit. Returns {number, sha, alreadyMerged, note}. Raises ValueError
    when the PR isn't the build's or isn't open, RuntimeError when gh refuses the merge (a conflict with main, a check)."""
    branch = f"claude/pv1-{item['id']}"
    fields = "state,baseRefName,headRefName,headRefOid,mergeCommit"
    view = json.loads(_run([gh(), "pr", "view", str(number), "--json", fields], cwd) or "{}")
    if view.get("baseRefName") != BASE or view.get("headRefName") != branch:
        raise ValueError(f"PR #{number} is not {branch} into {BASE} (base {view.get('baseRefName')!r}, head {view.get('headRefName')!r})")
    state = str(view.get("state") or "").upper()
    already = state == "MERGED"
    if not already:
        if state != "OPEN":
            raise ValueError(f"PR #{number} is {state.lower() or 'in no known state'}: nothing to land")
        if head and view.get("headRefOid") and view["headRefOid"] != head:
            raise ValueError(f"PR #{number} moved since CI went green (head {str(view['headRefOid'])[:8]}, tested {head[:8]})")
        _run([gh(), "pr", "merge", str(number), "--merge", *(["--match-head-commit", head] if head else [])], cwd)
        view = json.loads(_run([gh(), "pr", "view", str(number), "--json", fields], cwd) or "{}")
        if str(view.get("state") or "").upper() != "MERGED":
            raise RuntimeError(f"gh pr merge {number} answered, but the PR is {str(view.get('state') or '?').lower()}")
    sha = str((view.get("mergeCommit") or {}).get("oid") or "")
    note = f"PR #{number} {'was already merged' if already else 'merged'} into {BASE}" + (f" ({sha[:8]})" if sha else "")
    return {"number": number, "sha": sha, "alreadyMerged": already, "note": note}


def delete_branches(item: dict[str, Any], cwd: Path) -> list[str]:
    """After a build landed: delete its pushed branches on origin (the build's and its fix branches). Best effort."""
    base = f"claude/pv1-{item['id']}"
    out = []
    try:
        refs = _run(["git", "ls-remote", "--heads", "origin", base, f"{base}-fix*"], cwd).splitlines()
    except RuntimeError:
        return out
    for line in refs:
        ref = line.split("\t")[-1].removeprefix("refs/heads/")
        if ref == base or ref.startswith(f"{base}-fix"):
            try:
                _run(["git", "push", "-q", "origin", "--delete", ref], cwd)
                out.append(ref)
            except RuntimeError:
                pass
    return out
