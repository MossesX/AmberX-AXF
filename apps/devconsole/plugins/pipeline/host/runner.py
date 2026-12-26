"""The pipeline's runner plan (brought over from Pipeline v1): which steps of a building build run now. Pure (no store, no I/O, nothing started).

The groups come from Build Studio's splitter (`build-studio@1.parallel_groups`: steps that share a file never share a
group, order kept, a step with no files runs alone). Groups run one after another; inside the current group every step
may run side by side. So:

- the **current group** is the first group with a step that is not finished (`done` or `skipped`);
- a `failed` step in it **blocks** the build: nothing more runs until a fix (the build goes to `fix-pr` or `failed`);
- otherwise its `todo` steps **run now** and its `running` steps are left alone (never started twice);
- when every group is finished the build is **all done** and goes to `testing` (CI on its PR).

A step the groups don't name (added after the split) is reported as `unplanned` and never run: the build must be
split again first. Steps of a later group never start before the current group is finished.
"""
from __future__ import annotations

from typing import Any

FINISHED = {"done", "skipped"}


def plan_steps(groups: list[list[str]], steps: list[dict[str, Any]]) -> dict[str, Any]:
    """{state: run | wait | blocked | all-done | unsplit, group (1-based or None), run, running, failed, unplanned,
    note}. `run` = step ids to start now, in the plan's order."""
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
