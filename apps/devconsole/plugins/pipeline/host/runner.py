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

**Steps that left for a sub build** (Dec 31 2026, host/subbuild.py; `left_out`): a step that failed once moves out of
its build with every step that needs it, and the build goes on with the rest. Under both rules such a step is not
waited for, never started, never counted as blocking and never holds a step back: the plan reads it as finished and
names it in `moved`. The build is all done when every step that stayed is finished; it never waits for the sub build.

Under both rules a step the groups don't name (added after the split) is reported as `unplanned` and never run: the
build must be split again first.
"""
from __future__ import annotations

import re
from typing import Any

FINISHED = {"done", "skipped"}


PROVES_RE = re.compile(r"^prove\b", re.I)   # "Prove it …": the step that tries out what the others built (the splitter's PROVES_RE)


def no_rounds(build: dict[str, Any] | None) -> bool:
    """Whether a build runs by the no-rounds rule: its stored record carries `noRounds: true`. Any other build (one
    already running when the rule landed) finishes in rounds."""
    return isinstance(build, dict) and build.get("noRounds") is True


def left_out(steps: list[dict[str, Any]], build: dict[str, Any] | None = None) -> list[str]:
    """The steps that left the build for a sub build, in the plan's order: a step Build Studio marked `movedTo`, and
    every step a record of the build's `moved` list names (the host's own record of the move, host/subbuild.py)."""
    named = {str(x) for m in (build or {}).get("moved") or [] if isinstance(m, dict) for x in m.get("steps") or []}
    return [s["id"] for s in steps if s.get("movedTo") or str(s["id"]) in named]


def plan_steps(groups: list[list[str]], steps: list[dict[str, Any]], build: dict[str, Any] | None = None) -> dict[str, Any]:
    """{state: run | wait | blocked | all-done | unsplit, group (1-based or None), run, running, failed, unplanned,
    moved?, note}. `run` = step ids to start now, in the plan's order. `moved` (only when there are any) = the steps
    that left for a sub build (`left_out`): read as finished, so they are not waited for, not started and not counted as blocking. `build` = the build's stored record: with
    `noRounds: true` only `after` holds a step (`group` is then the first group with an unfinished step, kept for the
    callers that read it; it holds nothing back); without it, or left out, the build runs in rounds."""
    by_id = {s["id"]: s for s in steps}
    named = {x for g in groups for x in g}
    unplanned = [s["id"] for s in steps if s["id"] not in named]
    order = {s["id"]: i for i, s in enumerate(steps)}
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    gone = left_out(steps, build)
    out: dict[str, Any] = {"group": None, "run": [], "running": [], "failed": [], "unplanned": unplanned, **({"moved": gone} if gone else {})}
    if gone:   # they are no longer this build's to run: the plan goes on as if they were finished
        steps = [{**s, "status": "skipped"} if s["id"] in gone else s for s in steps]
        by_id = {s["id"]: s for s in steps}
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
