"""Builds sitting in `fix-merge-failed` (axf.health@1 check `fix-merge-failed`).

Brett, Dec 2 2026: when a build's CI fix PR merges green the lander merges the original PR right away and runs a quick
smoke test on main. When that fails the lander reverts the merge on main, sets the build to `fix-merge-failed`, hands
it to a Fable fix build and pushes one phone alert (notify type `lander.fix-merge-failed`). This item keeps the build on
the systems check banner for as long as it sits in that status, and goes green by itself when it leaves it.

  ok     no build is in fix-merge-failed
  error  one or more are: each with what broke, since when and the fix build it was handed to
  unknown the builds store can't be read

The item does not push (`push: False`): the lander already sent the alert for the failed merge. Builds are read through
the console server's builds store reader (builds@1), never from a plugin's files.
"""
from __future__ import annotations

from typing import Any, Callable

CHECK_ID = "fix-merge-failed"
STATUS = "fix-merge-failed"
BREAKS = "That build's change is not on main: its merge broke the smoke test and was reverted. It lands only after its fix build does."
MAX_LINES = 8


def _text(v: Any, n: int = 200) -> str:
    return " ".join(str(v or "").split())[:n]


def _fix_build(b: dict[str, Any]) -> str:
    """The fix build a failed fix merge was handed to: the record the lander keeps, else the newest fix PR's build."""
    for rec in (b.get("fixMerge"), b.get("failure"), b.get("landing")):
        if isinstance(rec, dict):
            v = rec.get("fixBuild")
            v = v.get("id") if isinstance(v, dict) else v
            if v:
                return _text(v, 120)
    prs = [p for p in (b.get("fixPrs") or []) if isinstance(p, dict) and p.get("build")]
    return _text(prs[-1]["build"], 120) if prs else ""


def _line(b: dict[str, Any]) -> str:
    failure = b.get("failure") if isinstance(b.get("failure"), dict) else {}
    why = _text(failure.get("why") or failure.get("summary"), 160)
    since = _text(b.get("statusAt"), 16).replace("T", " ")
    fix = _fix_build(b)
    parts = [_text(b.get("title") or b.get("id"), 90)]
    if why:
        parts.append(f"broke: {why}")
    if since:
        parts.append(f"since {since} UTC")
    parts.append(f"handed to fix build {fix}" if fix else "no fix build on record")
    return " · ".join(parts)


def judge(builds: list[dict[str, Any]] | None) -> dict[str, Any]:
    """Pure: the probe answer from the builds (tests call this directly). None = the store could not be read."""
    if builds is None:
        return {"status": "unknown", "summary": "The builds store can't be read, so builds in fix-merge-failed can't be listed."}
    rows = [b for b in builds if isinstance(b, dict) and b.get("status") == STATUS and not b.get("deleted")]
    if not rows:
        return {"status": "ok", "summary": "No build is in fix-merge-failed.", "count": 0}
    rows.sort(key=lambda b: str(b.get("statusAt") or ""))
    n = len(rows)
    details = [_line(b) for b in rows[:MAX_LINES]]
    if n > MAX_LINES:
        details.append(f"… and {n - MAX_LINES} more")
    first = _text(rows[0].get("title") or rows[0].get("id"), 90)
    summary = (f"{first}: its merge broke the smoke test on main and was reverted." if n == 1
               else f"{n} builds had their merge reverted on main after the smoke test failed.")
    return {"status": "error", "summary": summary, "details": details, "count": n,
            "builds": [_text(b.get("id"), 120) for b in rows], "link": f"row:{_text(rows[0].get('id'), 120)}"}


def read_builds() -> list[dict[str, Any]] | None:
    """Every build, or None when the store can't be read."""
    try:
        import builds_store  # the console server's one reader of the builds store
        doc = builds_store.read()
    except Exception:  # noqa: BLE001 — an unreadable store is an answer (unknown), never a crash of the monitor
        return None
    if not isinstance(doc, dict):
        return None
    return [b for b in doc.get("builds") or [] if isinstance(b, dict)]


def register(reg: Any, owner: str, read: Callable[[], list[dict[str, Any]] | None] = read_builds) -> str:
    return reg.register({"id": CHECK_ID, "label": "Fix merge failed (reverted on main)", "service": "console", "order": 8, "interval": 5 * 60,
                         "run": lambda: judge(read()), "breaks": BREAKS, "push": False,
                         "instructions": ["Nothing to do while its Fable fix build runs: the lander reverted the merge on main and handed the build over.",
                                          "Open the build's row in the Pipeline screen to see the failing smoke checks and the fix build.",
                                          "The item goes green when the build leaves fix-merge-failed (its fix landed, or you retried or cancelled it)."]}, owner)
