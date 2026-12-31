"""The last builds' numbers for the splitter's brief (build p-a22af5e9, Dec 31 2026).

Brett, Dec 31 2026: the splitter gets the numbers of the last builds with its brief: how long steps like these really
took, which files clashed and what made builds wait. So its guesses get better by themselves.

Pure Python, no imports of this build's other modules: splitter.py (a later step) reads the numbers and hands them in.

    brief(step_times, clash_counts, speeds, plan_files=(), last=20) -> str

step_times   [{"title", "files", "plannedMinutes", "realMinutes", "tries"}] of finished steps, oldest first
clash_counts {path: count}
speeds       [{"id", "title", "minutes", "slotsBusyAvg", "longestChainMinutes", "lost": [{"cause", "minutes"}]}],
             oldest first
plan_files   the files the plan names; steps on the same folders (then the same kinds of file) are shown first
last         how many of the latest steps and builds are read

No history at all gives "" so the brief is unchanged. The text is at most MAX_LINES lines.

Tested by host/test_history_brief.py.
"""
from __future__ import annotations

import posixpath

MAX_LINES = 40
STEP_LINES = 8
CLASH_LINES = 8
CAUSE_LINES = 6


def _num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f >= 0 else None  # drops NaN and negatives


def _fmt(v: float | None) -> str:
    if v is None:
        return "?"
    return str(int(round(v))) if abs(v - round(v)) < 0.05 else f"{v:.1f}"


def _folder(path: str) -> str:
    return posixpath.dirname(str(path).replace("\\", "/").strip("/"))


def _kind(path: str) -> str:
    name = posixpath.basename(str(path))
    ext = posixpath.splitext(name)[1].lower()
    if name.startswith("test_") or ".test." in name or name.startswith("test."):
        return "test" + ext
    return ext or name


def _likeness(files, folders: set[str], kinds: set[str]) -> int:
    """2 = touches one of the plan's folders, 1 = same kind of file only, 0 = neither."""
    files = [str(f) for f in (files or []) if f]
    if any(_folder(f) in folders for f in files):
        return 2
    if any(_kind(f) in kinds for f in files):
        return 1
    return 0


def _tries(s) -> int:
    t = _num(s.get("tries"))
    return int(t) if t else 1


def _group_line(label: str, steps: list) -> str:
    planned = [p for p in (_num(s.get("plannedMinutes")) for s in steps) if p is not None]
    real = [r for r in (_num(s.get("realMinutes")) for s in steps) if r is not None]
    again = sum(1 for s in steps if _tries(s) > 1)
    avg = lambda xs: sum(xs) / len(xs) if xs else None  # noqa: E731
    return (f"{label}: {len(steps)} step{'s' if len(steps) != 1 else ''}, planned {_fmt(avg(planned))} min on average, "
            f"really took {_fmt(avg(real))} min; {again} of {len(steps)} needed a second try.")


def _steps_part(step_times, plan_files, last: int) -> list[str]:
    steps = [s for s in (step_times or []) if isinstance(s, dict)][-last:] if last else []
    if not steps:
        return []
    folders = {_folder(f) for f in plan_files or () if f}
    kinds = {_kind(f) for f in plan_files or () if f}
    scored = [(_likeness(s.get("files"), folders, kinds), i, s) for i, s in enumerate(steps)]
    scored.sort(key=lambda t: (t[0], t[1]), reverse=True)  # likest first, then the newest
    out = ["How long steps like these really took (last %d finished steps):" % len(steps)]
    same_folder = [s for k, _, s in scored if k == 2]
    same_kind = [s for k, _, s in scored if k == 1]
    others = [s for k, _, s in scored if k == 0]
    if same_folder:
        out.append("- " + _group_line("On the plan's own folders", same_folder))
    if same_kind:
        out.append("- " + _group_line("On the same kinds of file", same_kind))
    if others:
        out.append("- " + _group_line("Elsewhere", others))
    for _, _, s in scored[:STEP_LINES]:
        title = " ".join(str(s.get("title") or "untitled step").split())[:80]
        t = _tries(s)
        out.append(f"  - {title}: planned {_fmt(_num(s.get('plannedMinutes')))} min, really "
                   f"{_fmt(_num(s.get('realMinutes')))} min, {t} tr{'y' if t == 1 else 'ies'}")
    return out


def _clash_part(clash_counts) -> list[str]:
    rows = []
    for path, n in (clash_counts or {}).items():
        c = _num(n)
        if path and c:
            rows.append((str(path), int(c)))
    if not rows:
        return []
    rows.sort(key=lambda r: (-r[1], r[0]))
    out = ["Files that clashed (most first; keep them in one step, or split them first):"]
    out += [f"- {p}: {n} clash{'es' if n != 1 else ''}" for p, n in rows[:CLASH_LINES]]
    if len(rows) > CLASH_LINES:
        out.append(f"- and {len(rows) - CLASH_LINES} more files")
    return out


def _wait_part(speeds, last: int) -> list[str]:
    builds = [b for b in (speeds or []) if isinstance(b, dict)][-last:] if last else []
    if not builds:
        return []
    lost: dict[str, float] = {}
    for b in builds:
        for item in b.get("lost") or []:
            if not isinstance(item, dict):
                continue
            m = _num(item.get("minutes"))
            cause = " ".join(str(item.get("cause") or "unknown").split())[:60]
            if m:
                lost[cause] = lost.get(cause, 0.0) + m
    mins = [m for m in (_num(b.get("minutes")) for b in builds) if m is not None]
    busy = [x for x in (_num(b.get("slotsBusyAvg")) for b in builds) if x is not None]
    chain = [x for x in (_num(b.get("longestChainMinutes")) for b in builds) if x is not None]
    avg = lambda xs: sum(xs) / len(xs) if xs else None  # noqa: E731
    out = [f"What made builds wait (last {len(builds)} build{'s' if len(builds) != 1 else ''}, minutes lost summed, "
           "biggest first):"]
    out.append(f"- A build took {_fmt(avg(mins))} min on average, the longest chain {_fmt(avg(chain))} min, "
               f"{_fmt(avg(busy))} slots busy on average.")
    rows = sorted(lost.items(), key=lambda r: (-r[1], r[0]))
    out += [f"- {cause}: {_fmt(m)} min" for cause, m in rows[:CAUSE_LINES]]
    if not rows:
        out.append("- Nothing was lost to waiting.")
    elif len(rows) > CAUSE_LINES:
        out.append(f"- and {len(rows) - CAUSE_LINES} smaller causes, {_fmt(sum(m for _, m in rows[CAUSE_LINES:]))} min")
    return out


def brief(step_times, clash_counts, speeds, plan_files=(), last: int = 20) -> str:
    """A short text of the last builds' numbers for the splitter; "" with no history."""
    try:
        last = max(0, int(last))
    except (TypeError, ValueError):
        last = 20
    parts = [p for p in (_steps_part(step_times, plan_files, last), _clash_part(clash_counts), _wait_part(speeds, last))
             if p]
    if not parts:
        return ""
    lines = ["The last builds' numbers (use them to size steps and keep clashing files apart):"]
    for p in parts:
        lines.append("")
        lines += p
    if len(lines) > MAX_LINES:
        lines = lines[:MAX_LINES]
    return "\n".join(lines)
