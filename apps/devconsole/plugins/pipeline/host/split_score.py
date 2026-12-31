"""Score a split on paper before the build takes it (build p-a22af5e9).

A split is a list of steps, each {"id", "title", "files": [...], "dependsOn": [ids], "why", "minutes": n}. Pure
Python, no side effects: nothing here reads or writes a file, starts a process or calls a model. The splitter calls
it (a later step wires it into splitter.py):

- `score(steps, slots)` runs the split on paper: a step starts once the steps it depends on are done and a slot is
  free; among the steps ready at the same moment, the one with the longest chain behind it goes first.
- `in_the_way(score, steps, slots)` says what keeps the slots empty, the text sent back to Fable once; None when the
  slots are busy enough or the plan is too small to cut (then `small_note(score)` says it is left small).
- `better(a, b, slots)` keeps the better of two splits: shorter longest chain, then more slots busy, then fewer
  wall minutes.
- `log_line(score, slots)` is the one plain line for the build's log.
- `covers_all(plan_ids, steps)` checks nothing of the plan was dropped by a split.
"""
from __future__ import annotations

import re
from typing import Any, Iterable

LONG_STEP_MINUTES = 15          # a step longer than this could be cut
BUSY_SHARE = 4 / 6              # four of six slots busy on average (scaled to the slot count)
SMALL_PLAN_STEPS = 2            # one or two short steps = a small plan, left small


def _minutes(step: dict) -> float:
    try:
        m = float(step.get("minutes") or 0)
    except (TypeError, ValueError):
        m = 0.0
    return max(m, 0.0)


def _num(x: float) -> float | int:
    """Round to a tenth and drop a trailing .0, so the numbers read plainly."""
    r = round(float(x), 1)
    return int(r) if r == int(r) else r


def _graph(steps: list[dict]) -> tuple[dict[str, dict], dict[str, list[str]]]:
    by_id: dict[str, dict] = {}
    for s in steps:
        by_id[str(s.get("id"))] = s
    deps: dict[str, list[str]] = {}
    for sid, s in by_id.items():
        # Only ids inside the split count; a step never waits on itself.
        deps[sid] = [str(d) for d in (s.get("dependsOn") or []) if str(d) in by_id and str(d) != sid]
    return by_id, deps


def _order(by_id: dict[str, dict], deps: dict[str, list[str]]) -> list[str]:
    """Steps in dependency order; a cycle (which the splitter never makes) is broken in list order."""
    done: list[str] = []
    seen: set[str] = set()
    visiting: set[str] = set()

    def visit(sid: str) -> None:
        if sid in seen or sid in visiting:
            return
        visiting.add(sid)
        for d in deps[sid]:
            visit(d)
        visiting.discard(sid)
        seen.add(sid)
        done.append(sid)

    for sid in by_id:
        visit(sid)
    return done


def _chains(by_id, deps, order) -> tuple[dict[str, float], dict[str, float], dict[str, str | None]]:
    """tail[s] = longest chain from s to the end (s included); head[s] / prev[s] = longest chain ending at s."""
    users: dict[str, list[str]] = {sid: [] for sid in by_id}
    for sid, ds in deps.items():
        for d in ds:
            users[d].append(sid)
    tail: dict[str, float] = {}
    for sid in reversed(order):
        tail[sid] = _minutes(by_id[sid]) + max((tail[u] for u in users[sid] if u in tail), default=0.0)
    head: dict[str, float] = {}
    prev: dict[str, str | None] = {}
    for sid in order:
        best, best_d = 0.0, None
        for d in deps[sid]:
            if d in head and head[d] > best:
                best, best_d = head[d], d
        head[sid] = best + _minutes(by_id[sid])
        prev[sid] = best_d
    return tail, head, prev


def score(steps: list[dict], slots: int = 6) -> dict[str, Any]:
    slots = max(int(slots or 1), 1)
    steps = list(steps or [])
    by_id, deps = _graph(steps)
    order = _order(by_id, deps)
    tail, head, prev = _chains(by_id, deps, order)
    position = {sid: i for i, sid in enumerate(by_id)}

    # The longest chain, end to start.
    chain: list[str] = []
    if head:
        end = max(head, key=lambda s: (head[s], -position[s]))
        cur: str | None = end
        while cur is not None:
            chain.append(cur)
            cur = prev[cur]
        chain.reverse()
    chain_minutes = sum(_minutes(by_id[s]) for s in chain)

    # Run it on paper.
    start: dict[str, float] = {}
    finish: dict[str, float] = {}
    running: list[str] = []
    pending = set(by_id)
    now = 0.0
    while pending or running:
        ready = [s for s in pending if all(d in finish and finish[d] <= now for d in deps[s])]
        ready.sort(key=lambda s: (-tail[s], position[s]))
        while ready and len(running) < slots:
            s = ready.pop(0)
            pending.discard(s)
            start[s] = now
            finish[s] = now + _minutes(by_id[s])
            running.append(s)
        if not running:  # only a cycle can leave pending steps that never get ready
            for s in sorted(pending, key=lambda x: position[x]):
                start[s] = finish[s] = now
            pending.clear()
            break
        now = min(finish[s] for s in running)
        running = [s for s in running if finish[s] > now]
    wall = max(finish.values(), default=0.0)

    # Slots busy over time: one [minute, busy] point at each moment the count changes.
    moments = sorted({0.0, wall, *start.values(), *finish.values()})
    over: list[list] = []
    area = 0.0
    for i, t in enumerate(moments):
        busy = sum(1 for s in by_id if start[s] <= t < finish[s])
        if not over or over[-1][1] != busy:
            over.append([_num(t), busy])
        if i + 1 < len(moments):
            area += busy * (moments[i + 1] - t)
    busy_avg = area / wall if wall > 0 else 0.0

    # What holds each step back: the dependency that finished last, or a free slot.
    holds = []
    for sid in by_id:
        wait = start[sid]
        if wait <= 0:
            continue
        on_deps = [d for d in deps[sid] if finish.get(d, 0.0) >= wait]
        waits_on = max(on_deps, key=lambda d: finish[d]) if on_deps else "a free slot"
        holds.append({"step": sid, "waitsOn": waits_on, "minutes": _num(wait),
                      "why": str(by_id[sid].get("why") or "").strip()})
    holds.sort(key=lambda h: (-float(h["minutes"]), position[h["step"]]))

    return {
        "steps": len(by_id),
        "minutes": _num(wall),
        "longestChainMinutes": _num(chain_minutes),
        "longestChain": chain,
        "busyAvg": _num(busy_avg),
        "busyOverTime": over,
        "holds": holds,
    }


# A "why" that names an exact thing: a file or dotted name, a call, a code word in backticks, a snake_case or
# camelCase identifier.
_EXACT = re.compile(r"`[^`]+`|\b\w+\(\)|\b[\w-]+\.[A-Za-z]\w*\b|\b[a-z0-9]+_[a-z0-9_]+\b|\b[a-z]+[A-Z]\w*\b")
# A "why" that only says the two share something: the same screen, page, topic, area or file.
_ONLY_SAME = re.compile(
    r"\b(same|shared?|both|also|one)\b[\w\s,/-]{0,24}\b(screens?|pages?|views?|topics?|areas?|parts?|files?|"
    r"folders?|components?|places?|features?|panels?)\b", re.I)


def _vague_why(why: str) -> str | None:
    """Why a step's wait is not a real output it needs, or None when it names one."""
    w = (why or "").strip()
    if not w:
        return "gives no reason"
    if _ONLY_SAME.search(w):
        return "names only the same screen, topic or file, not an output it needs"
    if not _EXACT.search(w):
        return "names no exact thing it needs"
    return None


def _busy_enough(sc: dict, slots: int) -> bool:
    return float(sc.get("busyAvg") or 0) >= BUSY_SHARE * max(int(slots or 1), 1)


def _small(sc: dict, steps: list[dict]) -> bool:
    return 0 < len(steps) <= SMALL_PLAN_STEPS and all(_minutes(s) <= LONG_STEP_MINUTES for s in steps) \
        or len(steps) == 0


def in_the_way(sc: dict, steps: list[dict], slots: int = 6) -> str | None:
    steps = list(steps or [])
    if _busy_enough(sc, slots) or _small(sc, steps):
        return None
    by_id, deps = _graph(steps)
    lines = [f"The split keeps {_num(sc['busyAvg'])} of {slots} slots busy on average over about "
             f"{_num(sc['minutes'])} minutes; cut it so at least {_num(BUSY_SHARE * slots)} are busy. "
             f"What is in the way:"]
    chain = sc.get("longestChain") or []
    if len(chain) > 1 or (chain and _minutes(by_id[chain[0]]) > LONG_STEP_MINUTES):
        parts = " -> ".join(f"{s} ({_num(_minutes(by_id[s]))} min)" for s in chain)
        lines.append(f"- The chain that sets the length, {_num(sc['longestChainMinutes'])} minutes: {parts}.")
    long_steps = [s for s in by_id.values() if _minutes(s) > LONG_STEP_MINUTES]
    for s in long_steps:
        lines.append(f"- {s['id']} takes {_num(_minutes(s))} minutes (over {LONG_STEP_MINUTES}): "
                     f"\"{s.get('title') or ''}\". Cut it into smaller steps that can run side by side.")
    for sid, s in by_id.items():
        if not deps[sid]:
            continue
        reason = _vague_why(str(s.get("why") or ""))
        if reason:
            lines.append(f"- {sid} waits on {', '.join(deps[sid])} but its why "
                         f"(\"{str(s.get('why') or '').strip()}\") {reason}; drop the wait or name the exact "
                         f"output (file, function, table) it needs.")
    if len(lines) == 1:
        lines.append(f"- {len(steps)} steps cannot fill {slots} slots; cut the work into more steps that "
                     f"depend only on outputs they really need.")
    lines.append("Keep every step of the plan; nothing may be dropped.")
    return "\n".join(lines)


def small_note(sc: dict) -> str:
    n = int(sc.get("steps") or 0)
    return (f"{n} step{'' if n == 1 else 's'}, about {_num(sc.get('minutes') or 0)} minutes: "
            f"a small plan, left small (nothing to cut).")


def better(a_steps: list[dict], b_steps: list[dict], slots: int = 6) -> list[dict]:
    a, b = score(a_steps, slots), score(b_steps, slots)
    ka = (float(a["longestChainMinutes"]), -float(a["busyAvg"]), float(a["minutes"]))
    kb = (float(b["longestChainMinutes"]), -float(b["busyAvg"]), float(b["minutes"]))
    return b_steps if kb < ka else a_steps


def log_line(sc: dict, slots: int = 6) -> str:
    n = int(sc.get("steps") or 0)
    busy = round(float(sc.get("busyAvg") or 0))
    line = (f"{n} step{'' if n == 1 else 's'}, about {_num(sc.get('minutes') or 0)} minutes, "
            f"{busy} of {slots} slots busy; ")
    holds = sc.get("holds") or []
    if not holds:
        return line + "nothing waits."
    h = holds[0]
    return line + f"the longest wait is {h['step']}, about {_num(h['minutes'])} minutes on {h['waitsOn']}."


def covers_all(plan_ids: Iterable, steps: list[dict]) -> bool:
    """True when every plan step is covered by some step of the split: by its id, or by its `planStep` /
    `planSteps` (a split step says which plan step(s) it carries out)."""
    covered: set[str] = set()
    for s in steps or []:
        covered.add(str(s.get("id")))
        ps = s.get("planStep")
        if ps is not None:
            covered.add(str(ps))
        for p in s.get("planSteps") or []:
            covered.add(str(p))
    return all(str(p) in covered for p in plan_ids)
