"""The pipeline's PR and CI watch (brought over from Pipeline v1): open one PR for a build whose steps are all done, and read its CI.

`open_pr(item, worktree)` runs, in the build's own worktree (branch `claude/pv1-<build id>`):

- commit what the steps left uncommitted (`git add -A`, one commit named after the build), never anything else;
- refuse when the branch has nothing on top of `origin/main` (no empty PRs);
- `git push -u origin <branch>` (never a force push);
- `gh pr create` once (a build that already has a PR keeps it: the push updates it);
- `gh workflow run android.yml --ref <branch>` once, because a push made with the GitHub App's token starts no
  pull_request run (a failed dispatch is said in the note, not fatal).

`ci_state(branch, head)` reads the latest `android.yml` run on the branch (`gh run list`): `waiting` when there is none
yet, it is for an older commit or still running (`started: False` when no run for the head has started at all); `green`;
or `red` with the failing jobs (`gh run view --json jobs`).

**GitHub trouble (Dec 18 2026).** Every failed `gh` call and every failed git push / fetch / ls-remote raises
`GitHubTrouble` (a RuntimeError, so every caller that catches RuntimeError still does) carrying `kind`, worked out from
what gh or git said (`classify`): `auth` (a dead, expired or under-scoped token), `rate` (the shared API limit),
`net` (GitHub did not answer: a timeout, DNS, a reset, a 5xx), `refused` (GitHub refused the push: non-fast-forward,
a protected branch, a pre-receive hook such as GH001 for a large file) or `gh` (anything else). Nothing is ever
force-pushed to get past a refusal. Opening a PR is idempotent across passes: when `gh pr create` fails (a PR for the
branch already exists, or GitHub made it and the answer was lost) the open PR for the branch is looked up
(`gh pr list --head`) and kept instead, so a half-done open-pr never opens a second PR.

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
CONFLICT_RE = re.compile(r"conflict|not mergeable", re.I)
BODY_MAX = 60000  # GitHub refuses a PR description over 65536 characters; every body is cut safely below it
FILES_MAX = 100  # a fix PR lists this many touched files, then says how many more
CUT_NOTE = "\n\n… (cut: the full text is over GitHub's limit for a PR description)\n"
SHORT_MAX = 2000  # the short description create_pr retries with when GitHub still says the body is too long
SHORT_NOTE = "\n\n… (short description: GitHub refused the full one as too long)\n"
TOO_LONG_RE = re.compile(r"body is too long|too long \(maximum is \d+ characters\)", re.I)


class GitHubTrouble(RuntimeError):
    """A gh call or a git push / fetch / ls-remote failed. `kind` is auth | rate | net | refused | gh (classify)."""

    def __init__(self, msg: str, kind: str = "gh"):
        super().__init__(msg)
        self.kind = kind


TROUBLE = [  # first match wins: a 403 for the rate limit is `rate`, not `auth`
    ("rate", re.compile(r"rate limit|secondary rate|abuse detection|HTTP 429|too many requests", re.I)),
    ("refused", re.compile(r"\[rejected\]|\[remote rejected\]|pre-receive hook declined|GH00[1-9]|GH01\d|protected branch|non-fast-forward|"
                           r"fetch first|push declined|exceeds GitHub's file size|updates were rejected", re.I)),
    ("auth", re.compile(r"bad credentials|authentication (failed|required)|requires authentication|HTTP 40[13]\b|gh auth login|"
                        r"could not read Username|invalid username or password|token (has )?expired|permission to \S+ denied|"
                        r"returned error: 40[13]|resource not accessible", re.I)),
    ("net", re.compile(r"timed out|timeout|could not resolve|connection (reset|refused|closed)|unable to access|HTTP 5\d\d|"
                       r"returned error: 5\d\d|unexpected EOF|\bEOF\b|TLS|network is unreachable|error connecting to|"
                       r"temporary failure|service unavailable|bad gateway", re.I)),
]
NET_GIT = ("push", "fetch", "ls-remote", "pull", "clone")


def classify(text: str) -> str:
    """What kind of GitHub trouble a gh or git error is: auth | rate | net | refused | gh."""
    return next((k for k, rx in TROUBLE if rx.search(text or "")), "gh")


class Conflict(RuntimeError):
    """The build's PR can't be merged into main because main moved under it and the two conflict (GitHub says
    mergeable CONFLICTING, or `gh pr merge` refuses for a merge conflict). land() reports it fix-pr: a conflict fix run
    merges main into the build and resolves it (fixer.merge_main)."""


def gh() -> str:
    return os.environ.get("AXF_PIPELINE_GH") or "gh"


def _run(argv: list[str], cwd: Path, timeout: int = 120) -> str:
    if argv[0] not in ("git", gh()):
        raise RuntimeError(f"the pipeline runs only git and gh, not {argv[0]}")
    remote = argv[0] == gh() or (len(argv) > 1 and argv[1] in NET_GIT)
    try:
        out = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        if remote:
            raise GitHubTrouble(f"{' '.join(argv[:3])} timed out after {timeout} s", "net") from e
        raise
    except FileNotFoundError as e:
        if argv[0] == gh():
            raise GitHubTrouble(f"{argv[0]} is not installed here", "gh") from e
        raise
    if out.returncode != 0:
        said = (out.stderr or out.stdout).strip()
        msg = f"{' '.join(argv[:3])} failed: {said[:300]}"
        if remote:
            raise GitHubTrouble(msg, classify(said))
        raise RuntimeError(msg)
    return out.stdout.strip()


def find_pr(branch: str, base: str, cwd: Path) -> tuple[int, str] | None:
    """The open PR from `branch` into `base`, if there is one (`gh pr list --head`): (number, url)."""
    raw = _run([gh(), "pr", "list", "--head", branch, "--base", base, "--state", "open", "--json", "number,url", "--limit", "1"], cwd)
    prs = json.loads(raw or "[]")
    if prs and isinstance(prs[0].get("number"), int):
        return prs[0]["number"], str(prs[0].get("url") or "")
    return None


def cap_body(text: str, limit: int = BODY_MAX) -> str:
    """A PR description GitHub will take: `text` as it is when it fits, else cut at a line end (when there is one in the
    last stretch) with a line saying it was cut, never longer than `limit` characters."""
    if len(text) <= limit:
        return text
    head = text[:max(0, limit - len(CUT_NOTE))]
    nl = head.rfind("\n")
    if nl >= len(head) - 2000:  # a nearby line end: don't stop half way through a line
        head = head[:nl]
    return head.rstrip() + CUT_NOTE


def file_lines(touches: list[str], limit: int = FILES_MAX) -> list[str]:
    """The touched files as a markdown list: the first `limit`, then one line saying how many more."""
    lines = [f"- `{f}`" for f in touches[:limit]]
    more = len(touches) - limit
    if more > 0:
        lines.append(f"- … and {more} more file{'' if more == 1 else 's'}")
    return lines


def short_body(text: str, limit: int = SHORT_MAX) -> str:
    """A short description for a PR whose full one GitHub refused as too long: the start of `text`, cut at a line end,
    with a line saying so. Never longer than `limit` characters."""
    head = text[:max(0, limit - len(SHORT_NOTE))]
    nl = head.rfind("\n")
    if nl > 0:
        head = head[:nl]
    return head.rstrip() + SHORT_NOTE


def create_pr(branch: str, base: str, title: str, body_file: Path, cwd: Path) -> tuple[int, str, bool]:
    """`gh pr create` once; when it fails, the open PR for the branch (one that already exists, or one GitHub made while
    the answer was lost) is kept instead. Returns (number, url, created). Raises the create's own error when there is
    none. The body file is cut below GitHub's limit first (cap_body), whoever wrote it. When GitHub still refuses the
    body as too long (it counts differently from us), the create is tried once more in the same call with a short
    description (short_body) instead of failing the same way every pass; that second answer is final."""
    body = body_file.read_text()
    capped = cap_body(body)
    if capped != body:
        body_file.write_text(capped)
    argv = [gh(), "pr", "create", "--head", branch, "--base", base, "--title", title, "--body-file", str(body_file)]
    try:
        url = _run(argv, cwd).splitlines()[-1].strip()
    except GitHubTrouble as e:
        try:
            found = find_pr(branch, base, cwd)
        except (GitHubTrouble, ValueError):
            found = None
        if found:
            return found[0], found[1], False
        if not TOO_LONG_RE.search(str(e)):
            raise e
        body_file.write_text(short_body(capped))
        url = _run(argv, cwd).splitlines()[-1].strip()  # once: a second refusal is raised as it is
    m = PR_RE.search(url)
    if not m:
        raise GitHubTrouble(f"gh pr create answered no PR url: {url[:200]}", "gh")
    return int(m.group(1)), url, True


def dispatch(branch: str, cwd: Path) -> None:
    """Start android.yml on the branch (`gh workflow run`). Raises GitHubTrouble when gh refuses."""
    _run([gh(), "workflow", "run", WORKFLOW, "--ref", branch], cwd)


def pr_body(item: dict[str, Any]) -> str:
    lines = [f"Build `{item['id']}` from Build Studio, built by the Dev Console's pipeline (one headless run per step).", "", "## Steps", ""]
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
    created = found = False
    if isinstance(pr.get("number"), int):
        number, url = pr["number"], pr.get("url") or ""
    else:
        body_file.parent.mkdir(parents=True, exist_ok=True)
        body_file.write_text(pr_body(item))
        number, url, created = create_pr(branch, BASE, title, body_file, worktree)
        found = not created
    try:
        dispatch(branch, worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    note = (f"PR #{number} {'opened' if created else 'found open' if found else 'updated'} ({ahead} commit{'' if ahead == 1 else 's'} on {branch}); "
            + ("CI dispatched" if dispatched else "CI dispatch failed, check-ci waits for a run"))
    return {"branch": branch, "number": number, "url": url, "created": created, "found": found, "committed": committed, "dispatched": dispatched, "note": note}


def ci_state(branch: str, head: str, cwd: Path) -> dict[str, Any]:
    """{state: waiting | green | red, url?, run?, failing?: [job names], note}."""
    raw = _run([gh(), "run", "list", "--branch", branch, "--workflow", WORKFLOW, "--limit", "1",
                "--json", "databaseId,status,conclusion,url,headSha"], cwd)
    runs = json.loads(raw or "[]")
    if not runs:
        return {"state": "waiting", "started": False, "note": f"no {WORKFLOW} run on {branch} yet"}
    r = runs[0]
    if head and r.get("headSha") and r["headSha"] != head:
        return {"state": "waiting", "started": False, "url": r.get("url"), "note": f"the latest run is for an older commit ({r['headSha'][:8]}, head {head[:8]})"}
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


def open_fix_pr(item: dict[str, Any], n: int, worktree: Path, since: str, body_file: Path, conflict: bool = False) -> dict[str, Any]:
    """Open fix attempt n's own PR, stacked on the build's branch: commit what the fix run left (if anything), push
    `claude/pv1-<id>-fix<n>` (never a force push), `gh pr create --base claude/pv1-<id>`, dispatch CI once on it.
    Returns {branch, base, number, url, touches, committed, dispatched, note}. Raises ValueError when the run changed
    nothing since `since` (the attempt is abandoned), RuntimeError when a command fails."""
    base = f"claude/pv1-{item['id']}"
    branch = f"{base}-fix{n}"
    pr = (item.get("build") or {}).get("pr") or {}
    title = f"{'Merge main' if conflict else 'Fix CI'} {n}: {(item.get('title') or item['id']).strip()}"[:120]
    committed = False
    try:  # a conflict fix's merge with main still in progress is committed even when its tree equals the build's
        merging = bool(_run(["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"], worktree))
    except RuntimeError:
        merging = False
    if merging or _run(["git", "status", "--porcelain"], worktree):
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
        f"Fix attempt {n} for build `{item['id']}` (PR #{pr.get('number', '?')}), made by the Dev Console's pipeline "
        + (f"after the PR conflicted with {BASE}: it merges {BASE} into the build and resolves the conflicts." if conflict else "after CI went red."),
        f"Stacked on `{base}`; merging it updates the build's PR.", "", "## Files", "", *file_lines(touches), "",
        "🤖 Generated with [Claude Code](https://claude.com/claude-code)", ""]))
    number, url, created = create_pr(branch, base, title, body_file, worktree)
    try:
        dispatch(branch, worktree)
        dispatched = True
    except RuntimeError:
        dispatched = False
    note = (f"fix {n}: PR #{number} {'opened' if created else 'found open'} on {branch} (stacked on {base}, {len(touches)} file{'' if len(touches) == 1 else 's'}); "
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
        dispatch(branch, worktree)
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
    when the PR isn't the build's or isn't open, Conflict when it conflicts with main (GitHub's `mergeable` is
    CONFLICTING, or the merge is refused for a conflict), RuntimeError when gh refuses the merge for anything else."""
    branch = f"claude/pv1-{item['id']}"
    fields = "state,baseRefName,headRefName,headRefOid,mergeCommit,mergeable"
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
        if str(view.get("mergeable") or "").upper() == "CONFLICTING":
            raise Conflict(f"PR #{number} conflicts with {BASE}: {BASE} moved while the build ran")
        try:
            _run([gh(), "pr", "merge", str(number), "--merge", *(["--match-head-commit", head] if head else [])], cwd)
        except RuntimeError as e:
            if CONFLICT_RE.search(str(e)):
                raise Conflict(f"PR #{number} conflicts with {BASE} ({str(e)[:200]})") from e
            raise
        view = json.loads(_run([gh(), "pr", "view", str(number), "--json", fields], cwd) or "{}")
        if str(view.get("state") or "").upper() != "MERGED":
            raise RuntimeError(f"gh pr merge {number} answered, but the PR is {str(view.get('state') or '?').lower()}")
    sha = str((view.get("mergeCommit") or {}).get("oid") or "")
    note = f"PR #{number} {'was already merged' if already else 'merged'} into {BASE}" + (f" ({sha[:8]})" if sha else "")
    return {"number": number, "sha": sha, "alreadyMerged": already, "note": note}


GATE_CONTEXT = "Sandbox approval (Brett)"   # the commit status the sandbox gate writes (deploy/sandbox-gate.mjs)
GATE_WRITER = "github-actions[bot]"         # who writes it: .github/workflows/merge-gate.yml, for an answer the VPS signed
GATE_STATES = {"pending": "pending", "success": "approved", "failure": "denied", "error": "failed"}


def merges_itself() -> bool:
    """Whether the pipeline merges a commit Brett approved (GATE_MERGE=off: the gate leaves the merge to others). By
    default the sandbox gate merges it, and the lander only finds it merged. Either way only an approved commit merges."""
    return os.environ.get("GATE_MERGE", "on").strip().lower() == "off"


def gate_installed() -> bool:
    """Whether the sandbox gate runs on this host (its cron file, written by `deploy/sandbox-gate.mjs --install`).
    AXF_PIPELINE_GATE=on | off says so by hand. It only changes what a waiting build says: a PR with no answer on its
    head commit never merges, gate or no gate on this host (with the gate on it waits its turn there; with none it
    waits for the gate to be switched on)."""
    how = os.environ.get("AXF_PIPELINE_GATE", "").strip().lower()
    if how in ("on", "off"):
        return how == "on"
    return (Path(os.environ.get("GATE_CRON_DIR") or "/etc/cron.d") / "sandbox-gate").is_file()


def gate_required(cwd: Path) -> bool | None:
    """Whether main's branch protection requires the sandbox gate's status (GATE_CONTEXT) to merge. With the sandbox
    gate switched off nothing writes that status, so a PR could then never merge: the lander says so as stuck instead
    of waiting. False when main has no protection or does not require it; None when it cannot be read (the merge then
    says itself whether GitHub refuses it). This piece only reads the protection, it never changes it."""
    try:
        raw = _run([gh(), "api", f"repos/{{owner}}/{{repo}}/branches/{BASE}/protection/required_status_checks"], cwd)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return False if re.search(r"not protected|HTTP 404|Not Found", str(e), re.I) else None
    try:
        got = json.loads(raw or "{}")
    except ValueError:
        return None
    if not isinstance(got, dict):
        return None
    names = [str(c) for c in got.get("contexts") or []] + [str((c or {}).get("context") or "") for c in got.get("checks") or [] if isinstance(c, dict)]
    return GATE_CONTEXT in names


def gate(number: int, cwd: Path) -> dict[str, Any]:
    """Where a PR stands at the sandbox gate: {state: merged | none | pending | approved | denied | failed, sha, note}.
    `approved` with `noScreen` = the gate passed it because it changes no screen; he was not asked.
    `none` = the gate has written no status for the PR's head (it has not seen the PR yet, or there is no gate).
    Read from the PR's own head commit, since the gate may have pulled main into the branch: his answer is always for
    one exact commit. Only a status GitHub Actions wrote counts (the merge gate's workflow is the one writer; a status
    of the same name from a token is not his answer). Anything that cannot be read raises: the caller then merges
    nothing."""
    view = json.loads(_run([gh(), "pr", "view", str(number), "--json", "state,headRefOid"], cwd) or "{}")
    if not isinstance(view, dict) or not view.get("state"):
        raise RuntimeError(f"gh pr view {number} answered nothing the gate can be read from")
    sha = str(view.get("headRefOid") or "")
    if str(view.get("state") or "").upper() == "MERGED":
        return {"state": "merged", "sha": sha, "note": ""}
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise RuntimeError(f"gh pr view {number} named no head commit")
    rows = json.loads(_run([gh(), "api", f"repos/{{owner}}/{{repo}}/commits/{sha}/statuses"], cwd) or "null")
    if not isinstance(rows, list):
        raise RuntimeError(f"the statuses of commit {sha[:8]} could not be read")
    mine = next((r for r in rows if isinstance(r, dict) and r.get("context") == GATE_CONTEXT
                 and isinstance(r.get("creator"), dict) and r["creator"].get("login") == GATE_WRITER), None)
    if mine is None:
        return {"state": "none", "sha": sha, "note": ""}
    words = str(mine.get("description") or "")
    # a build that changes no screen is passed by the gate itself, not by him (Brett, Dec 28 2026): its status says so
    return {"state": GATE_STATES.get(str(mine.get("state")), "pending"), "sha": sha, "note": words.split(": ", 1)[1] if ": " in words else "",
            "noScreen": mine.get("state") == "success" and words.startswith("No screen changed")}


def _mine(item: dict[str, Any], ref: str) -> bool:
    """Whether a branch is this build's: its own (claude/pv1-<id>) or one of its fix branches (…-fix<n>)."""
    base = f"claude/pv1-{item['id']}"
    return ref == base or re.fullmatch(rf"{re.escape(base)}-fix\d+", ref) is not None


def remote_branches(item: dict[str, Any], cwd: Path) -> list[str]:
    """The build's branches on origin (its own and its fix branches). Raises GitHubTrouble when origin can't be read."""
    base = f"claude/pv1-{item['id']}"
    refs = _run(["git", "ls-remote", "--heads", "origin", base, f"{base}-fix*"], cwd).splitlines()
    return [r for r in (line.split("\t")[-1].removeprefix("refs/heads/") for line in refs) if _mine(item, r)]


def delete_branches(item: dict[str, Any], cwd: Path, strict: bool = False) -> list[str]:
    """Delete the build's pushed branches on origin (the build's and its fix branches). Best effort after a landing;
    `strict` (a stop): any failure raises, so the caller tries again rather than leave a branch behind."""
    out = []
    try:
        refs = remote_branches(item, cwd)
    except RuntimeError:
        if strict:
            raise
        return out
    for ref in refs:
        try:
            _run(["git", "push", "-q", "origin", "--delete", ref], cwd)
            out.append(ref)
        except RuntimeError:
            if strict:
                raise
    return out


def open_prs(item: dict[str, Any], cwd: Path) -> list[dict[str, Any]]:
    """Every open PR whose head is one of the build's branches, whether Build Studio knows it or not (a PR made while
    GitHub's answer was lost is found too): [{number, url, head}]. Raises GitHubTrouble when GitHub can't be read."""
    raw = _run([gh(), "pr", "list", "--state", "open", "--search", f"head:claude/pv1-{item['id']}", "--json", "number,url,headRefName",
                "--limit", "50"], cwd)
    return [{"number": p["number"], "url": str(p.get("url") or ""), "head": p.get("headRefName")} for p in json.loads(raw or "[]")
            if isinstance(p, dict) and isinstance(p.get("number"), int) and _mine(item, str(p.get("headRefName") or ""))]


def close_pr(number: int, cwd: Path, why: str) -> None:
    """Close one PR with a comment saying why (never merged, never --admin). Raises GitHubTrouble when GitHub refuses."""
    _run([gh(), "pr", "close", str(int(number)), "--comment", why[:500]], cwd)
