"""A build the lander is stuck on (axf.health@1 check `lander-stall`).

Dec 5 2026, X Gallery: a fetch of main failed, the lander merged a stale main into the build's PR and from then on only
logged "main is not merged into the build yet" every minute. The build kept the lander's active place, so the
dispatcher launched nothing and every slot sat free. The watchdog now records a line repeated pass after pass with no
change as a stall: one lander-stall@1 row in the data-store namespace `lander/stalls` (table `lander_stalls`).

  ok      no row is stalled, or the namespace is empty
  error   one or more rows are stalled: which build, the repeated line, since when, and that no other build can start
  unknown the namespace can't be read

Auto fix clears the stall row (state `cleared`, clearedBy, clearedAt; the row stays as history), so on its next pass the
lander fetches main again and merges it into the build instead of repeating the line. The item does not push
(`push: False`): the watchdog already alerted the phone when it recorded the stall.

Rows are read and written through the console's data layer (server/data_store.py), never from another plugin's files.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

CHECK_ID = "lander-stall"
NAMESPACE = "lander/stalls"
# lander-stall@1 states are stalled | cleared; `open` is read as stalled too (an early writer's name for the same state)
STALLED = ("stalled", "open")
BREAKS = "The stuck build holds the lander's active place: no other build can start or land until it moves."
MAX_LINES = 8
BY = "systems-check:auto-fix"


def _text(v: Any, n: int = 200) -> str:
    return " ".join(str(v or "").split())[:n]


def _ds() -> Any:
    import data_store  # the console's data layer (apps/console-web/server)
    return data_store


def stalls_dir() -> Path:
    """Where `lander/stalls/<id>.json` lives as files (framework/schemas/data-store-paths.json); in cutover the data
    layer answers the same paths from axf-data. AXF_LANDER_STALLS_DIR overrides it (tests)."""
    if os.environ.get("AXF_LANDER_STALLS_DIR"):
        return Path(os.environ["AXF_LANDER_STALLS_DIR"])
    return _ds()._roots()["projects"] / "amberx-axf" / "_data" / "lander" / "stalls"


def _since(v: Any) -> str:
    s = _text(v, 40)
    return s[:16].replace("T", " ") + " UTC" if len(s) >= 16 and s[10:11] == "T" else s


def _line(r: dict[str, Any]) -> str:
    build = _text(r.get("build") or r.get("id"), 120)
    parts = [f"{build} is stuck in the lander"]
    line = _text(r.get("line"), 220)
    if line:
        passes = r.get("passes")
        parts.append(f'repeating "{line}"' + (f" ({passes} passes in a row)" if isinstance(passes, int) and passes > 0 else ""))
    if r.get("since"):
        parts.append(f"since {_since(r.get('since'))}")
    parts.append("no other build can start until it moves")
    return " · ".join(parts)


def judge(rows: list[dict[str, Any]] | None) -> dict[str, Any]:
    """Pure: the probe answer from the stall rows (tests call this directly). None = the namespace could not be read."""
    if rows is None:
        return {"status": "unknown", "summary": "The lander stalls (lander/stalls) can't be read, so a stuck lander can't be seen."}
    stalled = [r for r in rows if isinstance(r, dict) and r.get("state") in STALLED]
    if not stalled:
        return {"status": "ok", "summary": "The lander isn't stuck on any build.", "count": 0}
    stalled.sort(key=lambda r: str(r.get("since") or ""))
    n = len(stalled)
    details = [_line(r) for r in stalled[:MAX_LINES]]
    if n > MAX_LINES:
        details.append(f"… and {n - MAX_LINES} more")
    first = stalled[0]
    build = _text(first.get("build") or first.get("id"), 120)
    if n == 1:
        line = _text(first.get("line"), 160)
        summary = (f"The lander is stuck on {build}" + (f": it keeps logging \"{line}\"" if line else "")
                   + (f" since {_since(first.get('since'))}" if first.get("since") else "") + ". No other build can start.")
    else:
        summary = f"The lander is stuck on {n} builds, the oldest {build}" + (f" since {_since(first.get('since'))}" if first.get("since") else "") + ". No other build can start."
    return {"status": "error", "summary": summary, "details": details, "count": n,
            "builds": [_text(r.get("build") or r.get("id"), 120) for r in stalled], "link": f"row:{build}"}


def read_rows(directory: Path | None = None) -> list[dict[str, Any]] | None:
    """Every stall row (with `_file` set to where it came from), or None when the namespace can't be read.
    A missing folder is an empty namespace: no rows, not an error."""
    ds = _ds()
    d = directory or stalls_dir()
    try:
        names = ds.list_files(d)
    except FileNotFoundError:
        return []
    except Exception:  # noqa: BLE001 — an unreadable store is an answer (unknown), never a crash of the monitor
        return None
    out: list[dict[str, Any]] = []
    for rel in names or []:
        if "/" in rel or not rel.endswith(".json"):
            continue
        try:
            raw = ds.read_json(d / rel, None)
        except Exception:  # noqa: BLE001 — one unreadable row doesn't hide the others
            continue
        if isinstance(raw, dict):
            out.append({**raw, "_file": rel})
    return out


def clear_stalled(directory: Path | None = None, now: Callable[[], str] | None = None) -> dict[str, Any]:
    """The auto fix: mark every stalled row cleared (who, when), so the lander re-fetches and re-merges main next pass."""
    ds = _ds()
    d = directory or stalls_dir()
    rows = read_rows(d)
    if rows is None:
        return {"state": "failed", "message": "The lander stalls can't be read, so nothing was cleared."}
    stalled = [r for r in rows if r.get("state") in STALLED]
    if not stalled:
        return {"state": "done", "message": "No stalled build to clear."}
    at = (now or (lambda: datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")))()
    cleared, failed = [], []
    for r in stalled:
        rel = r.pop("_file")
        try:
            ds.write_json(d / rel, {**r, "state": "cleared", "clearedBy": BY, "clearedAt": at}, indent=1)
            cleared.append(_text(r.get("build") or r.get("id"), 120))
        except Exception as e:  # noqa: BLE001 — report it; the item stays red
            failed.append(f"{_text(r.get('build') or rel, 120)} ({_text(e, 80)})")
    if failed:
        return {"state": "failed", "message": f"Couldn't clear the stall of {', '.join(failed)}" + (f"; cleared {', '.join(cleared)}." if cleared else ".")}
    return {"state": "done", "message": f"Cleared the stall of {', '.join(cleared)}: the lander fetches main and merges it into the build on its next pass."}


def register(reg: Any, owner: str, read: Callable[[], list[dict[str, Any]] | None] = read_rows,
             clear: Callable[[], dict[str, Any]] = clear_stalled) -> str:
    return reg.register({"id": CHECK_ID, "label": "Lander stuck on a build", "service": "console", "order": 8, "interval": 5 * 60,
                         "run": lambda: judge(read()), "breaks": BREAKS, "push": False,
                         "autoFix": {"label": "Clear the stall so the lander merges main again", "run": clear},
                         "instructions": ["Auto fix clears the stall row: on its next pass the lander fetches main again and merges it into the build's PR.",
                                          "If it comes back, open the build's row in the Pipeline screen and read the lander log for the failed fetch or merge.",
                                          "The item goes green when no row in lander/stalls is stalled."]}, owner)
