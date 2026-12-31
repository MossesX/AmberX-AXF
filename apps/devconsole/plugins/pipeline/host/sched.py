"""Scheduler rules: a slot is never empty while there is work (build p-a22af5e9, Dec 31 2026).

Pure Python, no side effects: no store, no files, no clock. driver.py and launcher.py call it (later steps).

A build is {"id", "steps": [{"id", "files", "dependsOn", "minutes", "state"}]}, builds in queue order, the front
build first. A step's state is waiting | running | done | failed (missing = waiting).

- `chain_behind(build)`   {step id: minutes of the longest chain of steps that wait on it, itself included}
- `ready(build)`          the steps whose dependsOn are all done and that are not running, done or failed
- `pick(builds, slots=6, max_builds=None)`  [(build id, step id)] to start now, filling every free slot:
      1. the front build's ready steps first, the longest chain behind first (plan order breaks a tie);
      2. then the next builds in queue order, only steps whose files do not meet the files of running or
         just-picked steps of another build;
      3. inside one build a shared file is no reason to wait: each step works in its own copy;
      4. never more builds at once than `max_builds` (Brett's own number) when it is set, otherwise as many as
         fill the slots.
- `why_empty(builds, slots=6, max_builds=None)`  None when no slot is empty or nothing is queued, else one plain
      line that says why (the Pipeline page shows it).
"""
from __future__ import annotations

from typing import Any, Iterable

VERSION = "sched@1"
DEFAULT_SLOTS = 6
WAITING, RUNNING, DONE, FAILED = "waiting", "running", "done", "failed"


def _state(step: dict) -> str:
    return str(step.get("state") or WAITING)


def _steps(build: dict) -> list[dict]:
    return [s for s in (build.get("steps") or []) if isinstance(s, dict) and s.get("id")]


def _minutes(step: dict) -> float:
    try:
        m = float(step.get("minutes") or 0)
    except (TypeError, ValueError):
        return 0.0
    return m if m > 0 else 0.0


def _files(step: dict) -> list[str]:
    return [str(f).strip().lstrip("./") for f in (step.get("files") or []) if str(f).strip()]


def _meet(a: str, b: str) -> bool:
    """Two paths meet when they are the same file, or one is a folder (ends in /) holding the other."""
    if a == b:
        return True
    if a.endswith("/") and b.startswith(a):
        return True
    if b.endswith("/") and a.startswith(b):
        return True
    return False


def _shared(files: Iterable[str], others: Iterable[str]) -> str | None:
    others = list(others)
    for f in files:
        for o in others:
            if _meet(f, o):
                return o if f.endswith("/") else f     # name the file, not the folder holding it
    return None


def chain_behind(build: dict) -> dict[str, float]:
    steps = _steps(build)
    by_id = {s["id"]: s for s in steps}
    waiters: dict[str, list[str]] = {sid: [] for sid in by_id}
    for s in steps:
        for d in s.get("dependsOn") or []:
            if d in waiters and d != s["id"]:
                waiters[d].append(s["id"])
    memo: dict[str, float] = {}

    def walk(sid: str, path: frozenset) -> float:
        if sid in memo:
            return memo[sid]
        best = 0.0
        for w in waiters[sid]:
            if w in path:      # a loop in dependsOn: stop there instead of spinning
                continue
            best = max(best, walk(w, path | {w}))
        memo[sid] = _minutes(by_id[sid]) + best
        return memo[sid]

    return {sid: walk(sid, frozenset({sid})) for sid in by_id}


def ready(build: dict) -> list[dict]:
    steps = _steps(build)
    done = {s["id"] for s in steps if _state(s) == DONE}
    return [s for s in steps
            if _state(s) == WAITING and all(d in done for d in (s.get("dependsOn") or []))]


def _ordered_ready(build: dict) -> list[dict]:
    chain = chain_behind(build)
    order = {s["id"]: i for i, s in enumerate(_steps(build))}
    return sorted(ready(build), key=lambda s: (-chain.get(s["id"], 0.0), order[s["id"]]))


def _running(build: dict) -> list[dict]:
    return [s for s in _steps(build) if _state(s) == RUNNING]


def _plan(builds: list[dict], slots: int, max_builds: int | None) -> dict[str, Any]:
    """The one pass both pick() and why_empty() read: what starts, and why each ready step that does not was held."""
    builds = [b for b in (builds or []) if isinstance(b, dict) and b.get("id")]
    busy: dict[str, list[str]] = {}            # build id -> files of its running and just-picked steps
    active: list[str] = []                     # builds with a step running or picked, queue order kept
    running = 0
    for b in builds:
        run = _running(b)
        if run:
            active.append(b["id"])
            busy[b["id"]] = [f for s in run for f in _files(s)]
            running += len(run)
    free = max(0, int(slots) - running)
    picked: list[tuple[str, str]] = []
    held: list[dict] = []                      # {build, step, why, file?, other?}
    for b in builds:
        bid = b["id"]
        for s in _ordered_ready(b):
            if len(picked) >= free:
                break
            if bid not in active and max_builds and len(active) >= int(max_builds):
                held.append({"build": bid, "step": s["id"], "why": "limit"})
                continue
            clash = None
            for other, files in busy.items():
                if other == bid:
                    continue           # same build: each step in its own copy, a shared file never waits
                f = _shared(_files(s), files)
                if f:
                    clash = (f, other)
                    break
            if clash:
                held.append({"build": bid, "step": s["id"], "why": "file", "file": clash[0], "other": clash[1]})
                continue
            picked.append((bid, s["id"]))
            busy.setdefault(bid, []).extend(_files(s))
            if bid not in active:
                active.append(bid)
    return {"builds": builds, "free": free, "picked": picked, "held": held}


def pick(builds: list[dict], slots: int = DEFAULT_SLOTS, max_builds: int | None = None) -> list[tuple[str, str]]:
    return _plan(builds, slots, max_builds)["picked"]


def _queued(build: dict) -> bool:
    return any(_state(s) == WAITING for s in _steps(build))


def _blocked_line(build: dict) -> str:
    """Why a build with steps left has none ready: the steps they wait on."""
    steps = _steps(build)
    state = {s["id"]: _state(s) for s in steps}
    waits: list[str] = []
    for s in steps:
        if _state(s) != WAITING:
            continue
        for d in s.get("dependsOn") or []:
            if state.get(d) != DONE and d not in waits:
                waits.append(d)
    failed = [d for d in waits if state.get(d) == FAILED]
    missing = [d for d in waits if d not in state]
    if failed:
        return f"the steps left in {build['id']} wait on step {', '.join(failed)}, which failed"
    if missing:
        return f"the steps left in {build['id']} wait on step {', '.join(missing)}, which is not in the build"
    if waits:
        word = "step" if len(waits) == 1 else "steps"
        return f"the steps left in {build['id']} all wait on {word} {', '.join(waits)}"
    return f"the steps left in {build['id']} are not ready"


def why_empty(builds: list[dict], slots: int = DEFAULT_SLOTS, max_builds: int | None = None) -> str | None:
    plan = _plan(builds, slots, max_builds)
    empty = plan["free"] - len(plan["picked"])
    queued = [b for b in plan["builds"] if _queued(b)]
    if empty <= 0 or not queued:
        return None
    picked_ids = {(b, s) for b, s in plan["picked"]}
    reasons: list[str] = []
    seen_limit = False
    for b in queued:
        held = [h for h in plan["held"] if h["build"] == b["id"] and (h["build"], h["step"]) not in picked_ids]
        if any(h["why"] == "limit" for h in held):
            if not seen_limit:
                n = int(max_builds or 0)
                reasons.append(f"Brett's limit of {n} build{'s' if n != 1 else ''} is reached")
                seen_limit = True
            continue
        files = [h for h in held if h["why"] == "file"]
        if files:
            h = files[0]
            reasons.append(f"the next build {b['id']} shares {h['file']} with the running one ({h['other']})")
            continue
        if not ready(b):
            reasons.append(_blocked_line(b))
    if not reasons:
        return None
    n = empty
    head = f"{n} slot{'s' if n != 1 else ''} empty: "
    return head + "; ".join(reasons)
