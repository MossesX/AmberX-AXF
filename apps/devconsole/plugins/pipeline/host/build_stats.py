"""How fast was it: a build's speed numbers, worked out from its history (build-speed@1, build p-a22af5e9, Dec 31 2026).

Pure Python: no store, no files, no clock unless `now` is left out. It reads a build as Build Studio keeps it (the item
of `build-studio.plan`, PIPELINE.md):

    { id, title, status, startedAt, finishedAt, history: [ {at, from, to, why} ],
      buildSteps | steps: [ {id, status, runAt, updatedAt, minutes, after, result, tries?, testMinutes?} ],
      build: { merged: {at}, ci, pr, fixPrs } }

- a step ran from `runAt` (set when it went running) to `updatedAt` (its last report: done or failed; still running =
  now). A step never run (todo, skipped) counts for nothing.
- optional on a step, written by later steps of the pipeline: `tries` ([{at, end, state}] one per try, state failed |
  done) and `testMinutes` (minutes the step spent on tests). Without them a step whose result says it is on try 2 or
  later, or any step that ran, leaves a part of the history unknown: the build is `partial`, never a guess.
- the build's statuses after its steps (testing, fix-pr, built, landing) come from `history`: a testing stretch that
  ended red (-> fix-pr) and the fix run after it are tries that failed; the last testing stretch is the checks.

How the minutes split (they add up to the build's minutes when nothing is missing):
- the step window, first step started to last step ended, is followed back along the steps that held it up (the
  critical path: each step's latest-ending step it waits on, `after`); that is the longest chain.
- the least the steps could have taken is the longest single step on its own (net of failed tries and tests); the rest
  of the chain's work is **waiting on another step**, its failed tries **tries that failed**, its tests **tests**, and
  the gaps where nothing on the chain ran (a step ready but not started, splitting, opening the PR, landing) **an
  empty slot**.
- slots busy on average = every step's running minutes over the step window.

Functions: speed(build, slots=6, now=None), history(builds, last=20), fill_in(all_builds, slots=6, now=None),
step_times(builds). driver.py and the page call them (later steps).
"""
from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any

CAUSES = ("waiting on another step", "tests", "checks", "tries that failed", "an empty slot")
TRY_RE = re.compile(r"\btry (\d+) of \d+|fix run after|re-run after the fix run", re.I)
_BEFORE = {"planned", "pending", "queued", ""}
_STARTS = {"splitting", "building"}


def _at(iso: Any) -> float | None:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp() if iso else None
    except ValueError:
        return None


def _min(s: float) -> float:
    return s / 60.0


def _steps(build: dict) -> list[dict]:
    bs = build.get("buildSteps")
    return [s for s in (bs if isinstance(bs, list) and bs else build.get("steps") or []) if isinstance(s, dict)]


def _moves(build: dict) -> list[tuple[float, str, str]]:
    out = []
    for h in build.get("history") or []:
        if isinstance(h, dict) and h.get("from") != h.get("to"):
            t = _at(h.get("at"))
            if t is not None:
                out.append((t, str(h.get("from") or ""), str(h.get("to") or "")))
    return sorted(out, key=lambda x: x[0])


def _start(build: dict, moves: list[tuple[float, str, str]]) -> float | None:
    """When this run of the build started: startedAt, else its last move out of the queue in the history."""
    t = _at(build.get("startedAt"))
    if t is not None:
        return t
    last = None
    for at, fr, to in moves:
        if to in _STARTS and fr in _BEFORE:
            last = at
    return last


def _end(build: dict, moves: list[tuple[float, str, str]], now: float) -> tuple[float, bool]:
    landed = build.get("status") == "landed" or any(to == "landed" for _, _, to in moves)
    if landed:
        for t in (_at(build.get("finishedAt")), _at((build.get("build") or {}).get("merged", {}).get("at")
                                                     if isinstance((build.get("build") or {}).get("merged"), dict) else None)):
            if t is not None:
                return t, True
        lands = [at for at, _, to in moves if to == "landed"]
        return (lands[-1] if lands else now), True
    if build.get("status") == "failed":
        t = _at(build.get("finishedAt"))
        if t is not None:
            return t, False
    return now, False


def _run(step: dict, start: float, end: float, now: float) -> tuple[float, float] | None:
    """When a step ran, clipped to this run of the build; None when it never ran in it."""
    a = _at(step.get("runAt"))
    if a is None or step.get("status") in ("todo", "skipped"):
        return None
    b = now if step.get("status") == "running" else _at(step.get("updatedAt"))
    if b is None:
        return None
    a, b = max(a, start), min(b, end)
    return (a, b) if b > a else None


def _step_parts(step: dict, span: float) -> tuple[float, float, bool]:
    """(failed-try seconds, test seconds, known) of one run step; known False when its history lacks a part."""
    known = True
    failed = 0.0
    tries = step.get("tries")
    if isinstance(tries, list) and tries:
        for t in tries:
            a, b = (_at(t.get("at") or t.get("startedAt")), _at(t.get("end") or t.get("endedAt"))) if isinstance(t, dict) else (None, None)
            if a is None or b is None:
                known = False
            elif str(t.get("state")) == "failed":
                failed += max(0.0, b - a)
    elif step.get("status") == "failed":
        failed = span  # the whole step failed: all of it is a try that failed
    else:
        m = TRY_RE.search(str(step.get("result") or ""))
        if m and (m.group(1) is None or int(m.group(1)) > 1):
            known = False  # an earlier try failed, but how long it ran is not kept
    tests = 0.0
    if isinstance(step.get("testMinutes"), (int, float)) and not isinstance(step.get("testMinutes"), bool):
        tests = max(0.0, float(step["testMinutes"]) * 60.0)
    else:
        known = False
    failed = min(failed, span)
    tests = min(tests, span - failed)
    return failed, tests, known


def _chain(runs: dict[str, tuple[float, float]], steps: dict[str, dict], w0: float) -> tuple[list[str], float]:
    """The critical path: from the step that ended last, back through the latest-ending step each one waits on.
    Returns (step ids first to last, seconds of gaps on it where nothing on the chain ran)."""
    if not runs:
        return [], 0.0
    cur = max(runs, key=lambda k: (runs[k][1], k))
    chain, gaps = [cur], 0.0
    while True:
        a = runs[cur][0]
        before = [p for p in (steps[cur].get("after") or []) if p in runs and runs[p][1] <= a + 1e-6 and p not in chain]
        if not before:
            gaps += max(0.0, a - w0)
            break
        p = max(before, key=lambda k: (runs[k][1], k))
        gaps += max(0.0, a - runs[p][1])
        chain.append(p)
        cur = p
    return list(reversed(chain)), gaps


def _m(v: float) -> str:
    """Minutes in a line: whole from 10 up, one decimal below."""
    return str(int(round(v))) if v >= 10 else f"{v:g}"


def _line(minutes: int, busy: float, slots: int, chain_min: int, lost: list[dict], partial: bool) -> str:
    s = f"{minutes} minute{'' if minutes == 1 else 's'}, {busy:.1f} of {slots} slots busy, longest chain {chain_min} minutes"
    shown = [x for x in lost if x["minutes"] > 0]
    if shown:
        s += f"; lost most to {shown[0]['cause']} ({_m(shown[0]['minutes'])} min)"
        s += "".join(f", then {x['cause']} ({_m(x['minutes'])} min)" for x in shown[1:])
    else:
        s += "; nothing lost that the history shows"
    if partial:
        s += " (the history does not have all of it)"
    return s


def speed(build: dict, slots: int = 6, now: float | None = None) -> dict[str, Any]:
    """A build's speed numbers (the shape the page reads; see the module text)."""
    now = time.time() if now is None else now
    moves = _moves(build)
    start = _start(build, moves)
    partial = False
    if start is None:
        return {"minutes": 0, "landed": build.get("status") == "landed", "slots": slots, "slotsBusyAvg": 0.0,
                "longestChainMinutes": 0, "longestChain": [], "lost": [],
                "line": _line(0, 0.0, slots, 0, [], True), "partial": True}
    end, landed = _end(build, moves, now)
    end = max(end, start)
    lost = {c: 0.0 for c in CAUSES}

    steps = {str(s.get("id")): s for s in _steps(build) if s.get("id")}
    runs = {sid: r for sid, s in steps.items() if (r := _run(s, start, end, now))}
    for sid, s in steps.items():  # a step that ran but whose times are not kept
        if sid not in runs and s.get("status") in ("done", "failed", "running") and not _run(s, start, end, now):
            partial = True
    chain: list[str] = []
    busy = 0.0
    chain_s = 0.0
    if runs:
        w0, w1 = min(r[0] for r in runs.values()), max(r[1] for r in runs.values())
        parts = {}
        for sid, (a, b) in runs.items():
            f, t, known = _step_parts(steps[sid], b - a)
            parts[sid] = (f, t)
            partial = partial or not known
        busy = sum(b - a for a, b in runs.values()) / (w1 - w0) if w1 > w0 else 0.0
        chain, gaps = _chain(runs, steps, w0)
        chain_s = sum(runs[k][1] - runs[k][0] for k in chain)
        net = {k: (runs[k][1] - runs[k][0]) - sum(parts[k]) for k in runs}
        chain_net = sum(net[k] for k in chain)
        least = min(max(net.values()), chain_net)
        lost["waiting on another step"] += chain_net - least
        lost["tries that failed"] += sum(parts[k][0] for k in chain)
        lost["tests"] += sum(parts[k][1] for k in chain)
        lost["an empty slot"] += gaps + max(0.0, w0 - start)
        after = w1
    else:
        partial = True
        after = None

    # after the steps: the statuses the history shows (PR opened, checks, red checks and fix runs, landing)
    if after is not None and after < end:
        stretches = []
        cur_at, cur = after, None
        for at, _fr, to in moves:
            if at <= after:
                cur = to
                continue
            if at >= end:
                break
            stretches.append((cur_at, at, cur, to))
            cur_at, cur = at, to
        stretches.append((cur_at, end, cur, None))
        if not any(st in ("testing", "fix-pr") for _, _, st, _ in stretches) and landed:
            partial = True  # landed with no checks in its history
        for a, b, st, nxt in stretches:
            secs = max(0.0, b - a)
            if st == "testing":
                lost["tries that failed" if nxt == "fix-pr" else "checks"] += secs
            elif st == "fix-pr":
                lost["tries that failed"] += secs
            else:
                lost["an empty slot"] += secs

    minutes = round(_min(end - start))
    out_lost = [{"cause": c, "minutes": round(_min(v), 1)} for c, v in lost.items() if round(_min(v), 1) > 0]
    out_lost.sort(key=lambda x: (-x["minutes"], CAUSES.index(x["cause"])))
    busy_r = round(busy, 1)
    chain_min = round(_min(chain_s))
    return {"minutes": minutes, "landed": landed, "slots": slots, "slotsBusyAvg": busy_r,
            "longestChainMinutes": chain_min, "longestChain": chain, "lost": out_lost,
            "line": _line(minutes, busy_r, slots, chain_min, out_lost, partial), "partial": partial}


def _started(build: dict) -> float | None:
    return _start(build, _moves(build))


def history(builds: list[dict], last: int = 20, now: float | None = None) -> list[dict[str, Any]]:
    """The last `last` builds that started, oldest first: id, title, minutes, slots busy on average, landed."""
    started = [(t, n, b) for n, b in enumerate(builds) if isinstance(b, dict) and (t := _started(b)) is not None]
    started.sort(key=lambda x: (x[0], x[1]))
    out = []
    for _, _, b in started[-last:] if last > 0 else []:
        sp = b.get("speed") if isinstance(b.get("speed"), dict) and b.get("status") == "landed" else speed(b, now=now)
        out.append({"id": b.get("id"), "title": b.get("title", ""), "minutes": sp["minutes"],
                    "slotsBusyAvg": sp["slotsBusyAvg"], "landed": sp["landed"]})
    return out


def fill_in(all_builds: list[dict], slots: int = 6, now: float | None = None) -> list[dict]:
    """Works the numbers out for every build that started and keeps them on its record under "speed" (a build whose
    history lacks a part gets what can be worked out and "partial": true). Returns the builds it filled in."""
    done = []
    for b in all_builds:
        if isinstance(b, dict) and _started(b) is not None:
            b["speed"] = speed(b, slots=slots, now=now)
            done.append(b)
    return done


KINDS = (
    ("split", re.compile(r"^split .* into pieces", re.I)),
    ("fix", re.compile(r"^fix\b", re.I)),
    ("screen", re.compile(r"\b(screen|page|view|dialog|pop-?up|drop-?down|button|menu|toolbar|desktop|ui)\b", re.I)),
    ("data", re.compile(r"\b(data|store|model|table|schema|contract|record)s?\b", re.I)),
)


def step_kind(step: dict) -> str:
    """The kind of a step: its own `kind`, else read from its title (split | fix | screen | data | other)."""
    if isinstance(step.get("kind"), str) and step["kind"].strip():
        return step["kind"].strip()
    title = str(step.get("title") or "")
    return next((k for k, rx in KINDS if rx.search(title)), "other")


def step_times(builds: list[dict], now: float | None = None) -> dict[str, dict[str, Any]]:
    """For the splitter: how long finished steps really took against their planned minutes, by kind of step.
    {kind: {steps, plannedMinutes, realMinutes, ratio (real / planned, two decimals), avgPlanned, avgReal}}."""
    now = time.time() if now is None else now
    acc: dict[str, list[float]] = {}
    for b in builds:
        if not isinstance(b, dict):
            continue
        for s in _steps(b):
            if s.get("status") != "done":
                continue
            a, e = _at(s.get("runAt")), _at(s.get("updatedAt"))
            try:
                planned = float(s.get("minutes") or 0)
            except (TypeError, ValueError):
                planned = 0.0
            if a is None or e is None or e <= a or planned <= 0:
                continue
            k = acc.setdefault(step_kind(s), [0, 0.0, 0.0])
            k[0] += 1
            k[1] += planned
            k[2] += _min(e - a)
    return {kind: {"steps": int(n), "plannedMinutes": round(p, 1), "realMinutes": round(r, 1),
                   "ratio": round(r / p, 2) if p else 0.0, "avgPlanned": round(p / n, 1), "avgReal": round(r / n, 1)}
            for kind, (n, p, r) in sorted(acc.items())}
