"""The pipeline's runner plan (brought over from Pipeline v1): which steps of a building build run now. Pure (no store, no I/O, nothing started).

Two rules, picked per build by `no_rounds(build)`:

**No rounds** (Dec 30 2026; a build whose record carries `noRounds: true`). Only `after` holds a step:

- a `todo` step is **due** when every step in its `after` list is finished (`done` or `skipped`); the due steps
  **run now**, in the plan's order, as far as the step slots go (the caller's slot check);
- a file two steps both list holds neither back, and a step that lists no files does not run alone: steps that run
  side by side each get a worktree of their own and are merged when they end (host/together.py);
- a "Prove it …" step waits for every step before it, whatever its `after` list says;
- a `failed` step anywhere **blocks** the build: no new step starts, the running ones finish (the build goes to
  `fix-pr` or `failed`);
- when every step is finished the build is **all done** and goes to `testing` (CI on its PR).

**Rounds** (a build without `noRounds: true`: one that was already running when the rule above landed finishes this
way). The groups come from Build Studio's splitter (`build-studio@1.parallel_groups`: steps that share a file never
share a group, order kept, a step with no files runs alone). Groups run one after another; inside the current group
every step may run side by side. So:

- the **current group** is the first group with a step that is not finished (`done` or `skipped`);
- a `failed` step in it **blocks** the build: nothing more runs until a fix (the build goes to `fix-pr` or `failed`);
- otherwise its `todo` steps **run now** and its `running` steps are left alone (never started twice);
- when every group is finished the build is **all done** and goes to `testing` (CI on its PR).

Under both rules a step the groups don't name (added after the split) is reported as `unplanned` and never run: the
build must be split again first.

**One step's session** (build p-a22af5e9, Brett Dec 31 2026: "Run the test all at the end, dude. Why does it have to
run the test for each step?"). The second half of this file runs one step's session in its own copy, on the modules
the earlier steps of that build made (host/step_checks.py, host/step_env.py, host/join.py):

- `prepare_step(step, worktree)`  the server's shared things (`ensure_server`) and the copy linked to them
  (`prepare_copy`), so a step starts working within a minute; → {ok, did, missing, env}
- `step_brief(brief, step)`       the brief with every line that tells the step to run the whole test set replaced,
  and `step_rules_text(step)` added: a step runs no tests, the whole set runs once, at the end, on GitHub
- `session_settings(step, worktree)` / `claude_args(step, worktree)`  the session's `--settings`: its environment
  (`env_for_step`: `python` and the right Node first on PATH, the shared caches and the browser) and its command hook,
  the PreToolUse hook `step_checks.py hook` that refuses the whole set with a line saying why; user settings are not
  loaded (`--setting-sources project,local`), so the hub sync hook does not pour `_claude/` into the copy
- `end_step(step, worktree, since)` the step's end: the load check of the files it changed (seconds), then its quick
  check only where the splitter gave one (`quickCheck`, one minute at most); the log says what ran and why
- `run_session(step, worktree, brief, session)`  all of it around one session (`session` = the real launch, or a
  stand-in in tests); the step's copy is in the running list while it runs
- `refresh_running(done_step)`    called by the put-together stage when a step was put in: `bring_in` on the copies of
  the running steps `who_to_refresh` names, without stopping them and without losing their uncommitted work

The tests run once, at the end, on the finished build, on GitHub (CI on the build's PR); nothing here waits on them.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Callable

from . import join, step_checks, step_env

FINISHED = {"done", "skipped"}


PROVES_RE = re.compile(r"^prove\b", re.I)   # "Prove it …": the step that tries out what the others built (the splitter's PROVES_RE)


def no_rounds(build: dict[str, Any] | None) -> bool:
    """Whether a build runs by the no-rounds rule: its stored record carries `noRounds: true`. Any other build (one
    already running when the rule landed) finishes in rounds."""
    return isinstance(build, dict) and build.get("noRounds") is True


def plan_steps(groups: list[list[str]], steps: list[dict[str, Any]], build: dict[str, Any] | None = None) -> dict[str, Any]:
    """{state: run | wait | blocked | all-done | unsplit, group (1-based or None), run, running, failed, unplanned,
    note}. `run` = step ids to start now, in the plan's order. `build` = the build's stored record: with
    `noRounds: true` only `after` holds a step (`group` is then the first group with an unfinished step, kept for the
    callers that read it; it holds nothing back); without it, or left out, the build runs in rounds."""
    by_id = {s["id"]: s for s in steps}
    named = {x for g in groups for x in g}
    unplanned = [s["id"] for s in steps if s["id"] not in named]
    order = {s["id"]: i for i, s in enumerate(steps)}
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    out: dict[str, Any] = {"group": None, "run": [], "running": [], "failed": [], "unplanned": unplanned}
    if unplanned:
        return {**out, "state": "unsplit", "note": f"step {', '.join(str(num[x]) for x in unplanned)} is not in any group: split the build again first"}
    if not steps:
        return {**out, "state": "unsplit", "note": "the build has no steps"}
    if no_rounds(build):
        return {**out, **_plan_no_rounds(groups, steps)}
    for n, g in enumerate(groups, 1):
        ids = sorted([x for x in g if x in by_id], key=order.get)
        status = {x: by_id[x].get("status") or "todo" for x in ids}
        if all(v in FINISHED for v in status.values()):
            continue
        failed = [x for x in ids if status[x] == "failed"]
        running = [x for x in ids if status[x] == "running"]
        run = [] if failed else [x for x in ids if status[x] == "todo"]
        nums = lambda xs: ", ".join(str(num[x]) for x in xs)  # noqa: E731
        if failed:
            state, note = "blocked", f"group {n}: step {nums(failed)} failed; nothing more runs until it is fixed"
        elif run:
            state, note = "run", f"group {n}: run step {nums(run)}" + (f" (step {nums(running)} still running)" if running else "")
        else:
            state, note = "wait", f"group {n}: waiting for step {nums(running)}"
        return {**out, "state": state, "group": n, "run": run, "running": running, "failed": failed, "note": note}
    return {**out, "state": "all-done", "note": f"every step of {len(groups)} group{'' if len(groups) == 1 else 's'} is done: ready for testing"}


def _plan_no_rounds(groups: list[list[str]], steps: list[dict[str, Any]]) -> dict[str, Any]:
    """The no-rounds plan: {state, group, run, running, failed, note}. A todo step is due when every step in its
    `after` list is done or skipped (an id that names no step of the build holds nothing), and, for a "Prove it" step,
    every step before it too. Files are never looked at."""
    status = {s["id"]: s.get("status") or "todo" for s in steps}
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    nums = lambda xs: ", ".join(str(num[x]) for x in xs)  # noqa: E731
    if all(v in FINISHED for v in status.values()):
        return {"state": "all-done", "note": "every step is done: ready for testing"}
    group = next((n for n, g in enumerate(groups, 1) if any(status.get(x, "done") not in FINISHED for x in g)), None)
    failed = [s["id"] for s in steps if status[s["id"]] == "failed"]
    running = [s["id"] for s in steps if status[s["id"]] == "running"]
    still = f" (step {nums(running)} still running)" if running else ""
    if failed:
        return {"state": "blocked", "group": group, "running": running, "failed": failed,
                "note": f"step {nums(failed)} failed; no new step starts until it is fixed{still}"}
    run: list[str] = []
    held: dict[str, list[str]] = {}
    for i, s in enumerate(steps):
        if status[s["id"]] != "todo":
            continue
        needs = [a for a in s.get("after") or [] if a in status and a != s["id"]]
        if PROVES_RE.match(str(s.get("title") or "")) or PROVES_RE.match(str(s.get("text") or "")):
            needs += [o["id"] for o in steps[:i] if o["id"] not in needs]
        waits = sorted((a for a in needs if status[a] not in FINISHED), key=num.get)
        if waits:
            held[s["id"]] = waits
        else:
            run.append(s["id"])
    if run:
        return {"state": "run", "group": group, "run": run, "running": running, "note": f"run step {nums(run)}{still}"}
    if running:
        return {"state": "wait", "group": group, "running": running, "note": f"waiting for step {nums(running)}"}
    # nothing due and nothing running: the steps left wait on each other (an `after` list that goes in a circle)
    return {"state": "wait", "group": group,
            "note": "no step can start: " + "; ".join(f"step {num[x]} waits for step {nums(w)}" for x, w in held.items())}


# ── one step's session (build p-a22af5e9, Dec 31 2026) ────────────────────────────────────────────────────────────────

HOST = Path(__file__).resolve().parent
HOOK = HOST / "step_checks.py"
SETTING_SOURCES = "project,local"   # no user settings: the hub sync hook (SessionStart) stays out of a step's copy
STEP_FILE = ".pv1-step.json"        # the step's record for the hook, in the copy's git folder (never in the diff)
WHOLE_SET_DONE = ("The tests of the files this step changes are written with it; they run once, at the end, on the "
                  "finished build, on GitHub (a step runs none).")

_RUNNING: dict[str, dict[str, Any]] = {}   # step id -> {"step", "worktree", "build_branch"}: the copies running now
_RUNNING_LOCK = threading.Lock()


def _sid(step: dict[str, Any] | None) -> str:
    return str((step or {}).get("id") or "")


def prepare_step(step: dict[str, Any] | None, worktree: str | Path, repo: str | Path | None = None) -> dict[str, Any]:
    """The server's shared things (made once, safe to run again) and the step's copy linked to them (no installs when
    the shared set is there). → {ok, did, missing, env, server, copy}."""
    server = step_env.ensure_server(repo)
    copy = step_env.prepare_copy(worktree, repo=repo)
    return {"ok": bool(server.get("ok")) and bool(copy.get("ok")), "did": [*server.get("did", []), *copy.get("did", [])],
            "missing": [*server.get("missing", []), *copy.get("missing", [])], "env": copy.get("env") or {},
            "server": server, "copy": copy}


def _whole_set_line(line: str) -> bool:
    """Whether a brief line tells the step to run the whole set (a command in backticks the hook would refuse)."""
    return any(step_checks.refuse_whole_set(c) for c in re.findall(r"`([^`]+)`", line))


def step_brief(brief: str, step: dict[str, Any] | None) -> str:
    """The brief a step's session is given: a line that tells it to run the whole set is replaced by the line that it
    runs none (its numbering kept), and the step's test rules (`step_rules_text`) are added at the end."""
    out = []
    for line in (brief or "").splitlines():
        if _whole_set_line(line):
            lead = re.match(r"^(\s*(?:[-*]|\d+[.)])\s+)?", line).group(0)
            out.append(lead + WHOLE_SET_DONE)
        else:
            out.append(line)
    text = "\n".join(out).rstrip()
    return (text + "\n\n" if text else "") + "## Tests in this step\n\n" + step_checks.step_rules_text(step) + "\n"


def step_file(worktree: str | Path) -> Path:
    """Where the step's record for the hook goes: the copy's own git folder, so it is never a changed file."""
    wt = Path(worktree)
    try:
        gd = subprocess.run(["git", "-C", str(wt), "rev-parse", "--absolute-git-dir"], capture_output=True, text=True,
                            timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        gd = ""
    return (Path(gd) if gd else wt) / STEP_FILE


def write_step_file(step: dict[str, Any] | None, worktree: str | Path) -> Path:
    """The step's id, title and quick check, for the hook's wording. A hand-off to the session's hook, removed at the
    step's end; nothing is kept in it."""
    f = step_file(worktree)
    s = step or {}
    rec = {"id": _sid(s), "title": s.get("title") or "", "quickCheck": step_checks.quick_of(s)}
    f.write_text(json.dumps(rec))  # axf-data: not data (the running step's record handed to its own hook, removed at its end)
    return f


def hook_command(worktree: str | Path, python: str | None = None) -> str:
    """The session's PreToolUse (Bash) hook: step_checks.py hook, with the step's record named."""
    return (f"AXF_STEP_FILE={shlex.quote(str(step_file(worktree)))} "
            f"{shlex.quote(python or sys.executable)} {shlex.quote(str(HOOK))} hook")


def session_env(worktree: str | Path, repo: str | Path | None = None) -> dict[str, str]:
    """The session's environment on top of the process's: env_for_step (PATH with `python` and the right Node first,
    the shared caches, the browser for screen tests) and AXF_STEP_FILE."""
    return {**step_env.env_for_step(worktree, repo), "AXF_STEP_FILE": str(step_file(worktree))}


def session_settings(step: dict[str, Any] | None, worktree: str | Path, repo: str | Path | None = None) -> dict[str, Any]:
    """The session's `--settings`: its environment and the command hook that refuses the whole set."""
    return {"env": session_env(worktree, repo),
            "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": hook_command(worktree)}]}]}}


def claude_args(step: dict[str, Any] | None, worktree: str | Path, base: list[str] | None = None,
                repo: str | Path | None = None) -> list[str]:
    """The headless run's arguments: `base` (the launcher's CLAUDE_ARGS) with its `--settings` replaced by
    session_settings and `--setting-sources project,local` added (the user's hooks, the hub sync among them, stay out)."""
    if base is None:
        from . import launcher
        base = list(launcher.CLAUDE_ARGS)
    out: list[str] = []
    skip = False
    for a in base:
        if skip:
            skip = False
            continue
        if a in ("--settings", "--setting-sources"):
            skip = True
            continue
        out.append(a)
    return out + ["--setting-sources", SETTING_SOURCES, "--settings", json.dumps(session_settings(step, worktree, repo))]


def changed_files(worktree: str | Path, since: str = "") -> list[str]:
    """The files a step changed in its copy: committed since `since`, uncommitted, and new (not ignored)."""
    wt = str(worktree)

    def lines(*args: str) -> list[str]:
        r = subprocess.run(["git", "-C", wt, *args], capture_output=True, text=True, timeout=60)
        return [x for x in r.stdout.splitlines() if x.strip()] if r.returncode == 0 else []
    files = (lines("diff", "--name-only", since, "HEAD") if since else []) + lines("diff", "--name-only", "HEAD") \
        + lines("ls-files", "--others", "--exclude-standard")
    return sorted(set(files))


def end_step(step: dict[str, Any] | None, worktree: str | Path, since: str = "", files: list[str] | None = None,
             limit_seconds: float = step_checks.QUICK_LIMIT, commands: list[list[str]] | None = None) -> dict[str, Any]:
    """The step's end: the load check of the files it changed (seconds), then its quick check only where the splitter
    gave one (one minute at most, stopped there). No other test runs. → {ok, load, quick, log: [lines]}."""
    changed = changed_files(worktree, since) if files is None else list(files)
    load = step_checks.run_load_check(changed, worktree)
    log = [f"load check of {len(changed)} changed file{'' if len(changed) == 1 else 's'}: {'ok' if load['ok'] else 'FAILED'}"]
    log += ["  " + x for x in load["out"].splitlines()]
    q = step_checks.quick_of(step)
    if q:
        quick = step_checks.quick_check(step, worktree, limit_seconds=limit_seconds, commands=commands)
        state = ("stopped at its minute" if quick["stopped"] else "ok" if quick["ok"] else
                 "FAILED" if quick["ran"] else "found no test to run")
        log.append(f"quick check ran ({', '.join(q['files'])}): {state}; why: {q['why'] or '(the splitter gave none)'}")
        log += ["  " + x for x in (quick.get("out") or "").splitlines()]
    else:
        quick = {"ran": False, "ok": None, "stopped": False, "out": "no quick check for this step"}
        log.append("no quick check: the splitter gave this step none, so it ran no tests (the whole set runs once, at the end, on GitHub)")
    ok = load["ok"] and quick["ok"] is not False
    return {"ok": ok, "load": load, "quick": quick, "files": changed, "log": log}


def running() -> list[dict[str, Any]]:
    """The steps running now in this process: [{"step", "worktree", "build_branch"}]."""
    with _RUNNING_LOCK:
        return [dict(r) for r in _RUNNING.values()]


def mark_running(step: dict[str, Any], worktree: str | Path, build_branch: str) -> None:
    with _RUNNING_LOCK:
        _RUNNING[_sid(step) or str(worktree)] = {"step": step, "worktree": str(worktree), "build_branch": build_branch}


def mark_ended(step: dict[str, Any] | None, worktree: str | Path | None = None) -> None:
    with _RUNNING_LOCK:
        _RUNNING.pop(_sid(step) or str(worktree), None)


def refresh_running(done_step: dict[str, Any], running_steps: list[dict[str, Any]] | None = None,
                    build_branch: str | None = None) -> list[dict[str, Any]]:
    """A step was put in: bring the build's branch into the copies of the running steps it touches (`who_to_refresh`),
    without stopping them and without losing their uncommitted work (`bring_in`). `running_steps` = [{"step",
    "worktree", "build_branch"?}] (default the steps running now); `build_branch` = the build's branch when a running
    entry names none. → one {"id", "worktree", **bring_in's answer} per copy brought up to date (or tried)."""
    rows = running() if running_steps is None else list(running_steps)
    by_step = {id(r["step"]): r for r in rows if isinstance(r, dict) and isinstance(r.get("step"), dict)}
    out = []
    for s in join.who_to_refresh(done_step, [r["step"] for r in by_step.values()]):
        r = by_step[id(s)]
        branch = r.get("build_branch") or build_branch
        if not branch:
            out.append({"id": _sid(s), "worktree": r.get("worktree"), "ok": False, "clashed": [], "changed": [],
                        "note": "no build branch named; nothing changed"})
            continue
        out.append({"id": _sid(s), "worktree": r.get("worktree"), **join.bring_in(r["worktree"], branch)})
    return out


def run_session(step: dict[str, Any], worktree: str | Path, brief: str, session: Callable[..., Any],
                build_branch: str = "", since: str = "", prepare: bool = True, repo: str | Path | None = None,
                limit_seconds: float = step_checks.QUICK_LIMIT, commands: list[list[str]] | None = None) -> dict[str, Any]:
    """Run one step's session in its copy: prepare the copy, hand the session its brief (with the step's test rules),
    its arguments (environment + the hook that refuses the whole set) and its environment, then the step's end (load
    check, quick check where given). No wait on the whole test set anywhere: that runs once, at the end, on GitHub.
    `session(brief=, args=, env=, cwd=)` is the real launch (or a stand-in); its answer is kept as `session`."""
    wt = Path(worktree)
    if not since:
        r = subprocess.run(["git", "-C", str(wt), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=30)
        since = r.stdout.strip() if r.returncode == 0 else ""
    prep = prepare_step(step, wt, repo) if prepare else {"ok": True, "did": [], "missing": [], "env": {}}
    sfile = write_step_file(step, wt)
    env = {**os.environ, **session_env(wt, repo)}
    mark_running(step, wt, build_branch)
    try:
        said = session(brief=step_brief(brief, step), args=claude_args(step, wt, repo=repo), env=env, cwd=str(wt))
    finally:
        mark_ended(step, wt)
        sfile.unlink(missing_ok=True)
    end = end_step(step, wt, since, limit_seconds=limit_seconds, commands=commands)
    log = [f"prepared: {'; '.join(prep['did']) or 'nothing to do'}"] + [f"missing: {m}" for m in prep["missing"]] + end["log"]
    return {**end, "prepared": prep, "session": said, "log": log}
