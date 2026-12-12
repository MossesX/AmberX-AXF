"""Pipeline v1's fixer: one headless fix run for a build whose PR went red (status `fix-pr`).

PIPELINE.md: a fix goes out as **its own PR**, so a fix gets its own branch and worktree, never the build's:

- attempt `n` (= the build's fix PRs so far + 1, at most Build Studio's `fixCap`, read from `build-studio@1.control()`)
  works in `<data>/worktrees/<build id>-fix<n>` on branch `claude/pv1-<build id>-fix<n>`, made off the build's pushed
  branch (`origin/claude/pv1-<build id>`);
- the **fix brief** is the only hand-over: the build's rules, the PR and the attempt, the failing jobs, the tail of the
  failing CI log (`gh run view <run> --log-failed`, capped), then `Done means:` (FIX_DONE_MEANS);
- the run is the same launch as a step (launcher.start_step: prepare once, brief file, start commit kept as
  `refs/pv1/fix<n>`, `deploy/claude-headless.sh` detached) on the build's model, Opus or Fable only.

Pushing the fix, opening its PR and reporting `fixPr` (Build Studio then works out what it retests) is the next piece.
"""
from __future__ import annotations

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
    "No check, test, rule or baseline is weakened, skipped or deleted to make CI green.",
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
    lines = ["Rules every build follows (Build Studio → Rules; only rules that are on):"]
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
             "Failing log (last lines):\n```\n" + (log_tail(log) or "(the log was not available)") + "\n```",
             "Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(FIX_DONE_MEANS, 1))]
    return "\n\n".join(x for x in parts if x)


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
    name = f"pv1-{bid}-{step}"[:60]
    prepare = [] if wt.exists() else [["git", "-C", str(r), "fetch", "-q", "origin", build_branch],
                                      ["git", "-C", str(r), "worktree", "add", "-b", branch, str(wt), f"origin/{build_branch}"]]
    lane = "emergency" if item.get("emergency") else "regular"
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(brief_file), "--log", f"{name}.log", "--lane", lane,
            "--", "--model", model_id]
    return {"build": bid, "step": step, "attempt": n, "model": model, "modelId": model_id, "lane": lane, "branch": branch,
            "base": f"origin/{build_branch}", "worktree": str(wt), "briefFile": str(brief_file), "brief": "", "name": name,
            "prepare": prepare, "argv": argv, "cwd": str(wt)}


def launched(plan: dict[str, Any]) -> str:
    """The start commit of this attempt's fix run when it was already launched here, else ''."""
    wt = Path(plan["worktree"])
    return launcher.started(wt, plan["step"]) if wt.is_dir() else ""
