"""Builds you can see but can't open or archive (axf.health@1 check `build-reach`).

Dec 8 2026: B-3522 (fix-forward-4ed51f192-1) showed as active `building` in the pipeline summary for four days while
the Active tab was empty, pipeline_build said not found and archive said it did not exist: the row's profile tag was
'all', which only the summary read. The watchdog's build reach watch (deploy/watchdog/watches/build-reach.mjs) now
checks every row the summary shows against pipeline_build and archive's own lookup (a dry run), and the summary's
activeCount against the Active tab, and keeps one build-reach@1 row per finding in the data-store table
`watchdog_build_reach` (keys console/watchdog/build-reach/<id>.json).

  ok      no finding is open, or the table is empty
  error   one or more findings are open: which build, which check, since when
  unknown the table can't be read

The item does not push (`push: False`): the watchdog alerted the phone once when each finding opened. It goes green
by itself when the watch finds the row reachable again (or the build leaves the summary).
"""
from __future__ import annotations

from typing import Any, Callable

CHECK_ID = "build-reach"
TABLE = "watchdog_build_reach"
BREAKS = "A build the pipeline shows that can't be opened or archived is a ghost: it reads as active and nothing can clear it."
MAX_LINES = 8
KIND_SAYS = {"detail": "can't be opened by its ID (pipeline_build: not found)", "archive": "can't be archived (archive finds no such build)"}


def _text(v: Any, n: int = 200) -> str:
    return " ".join(str(v or "").split())[:n]


def _since(v: Any) -> str:
    s = _text(v, 40)
    return s[:16].replace("T", " ") + " UTC" if len(s) >= 16 and s[10:11] == "T" else s


def _line(r: dict[str, Any]) -> str:
    kind = r.get("kind")
    head = _text(r.get("why"), 220) if kind == "active-count" else f"{_text(r.get('build'), 120)} ({_text(r.get('status'), 40) or 'no status'}) {KIND_SAYS.get(kind, 'is unreachable')}"
    return head + (f" · since {_since(r.get('firstSeenAt'))}" if r.get("firstSeenAt") else "")


def judge(rows: list[dict[str, Any]] | None) -> dict[str, Any]:
    """Pure: the probe answer from the finding rows (tests call this directly). None = the table could not be read."""
    if rows is None:
        return {"status": "unknown", "summary": "The build reach findings (watchdog_build_reach) can't be read, so a ghost build can't be seen."}
    open_ = sorted([r for r in rows if isinstance(r, dict) and r.get("state") == "open"], key=lambda r: str(r.get("firstSeenAt") or ""))
    if not open_:
        return {"status": "ok", "summary": "Every build the pipeline shows can be opened and archived, and the Active tab matches the summary.", "count": 0}
    n = len(open_)
    details = [_line(r) for r in open_[:MAX_LINES]] + ([f"… and {n - MAX_LINES} more"] if n > MAX_LINES else [])
    builds = sorted({_text(r.get("build"), 120) for r in open_ if r.get("build")})
    summary = (_line(open_[0]) + "." if n == 1 else f"{n} build reach findings are open" + (f" ({', '.join(builds[:4])}{'…' if len(builds) > 4 else ''})" if builds else "") + ".")
    out = {"status": "error", "summary": summary, "details": details, "count": n, "builds": builds}
    if builds:
        out["link"] = f"row:{builds[0]}"
    return out


def read_rows() -> list[dict[str, Any]] | None:
    """Every open finding row (the row query on axf-data), or None when it can't be read."""
    try:
        import data_store  # the console's data layer (apps/console-web/server)
        return data_store.rows_all(TABLE, where={"state": "open"})
    except Exception:  # noqa: BLE001 — an unreadable table is an answer (unknown), never a crash of the monitor
        return None


def register(reg: Any, owner: str, read: Callable[[], list[dict[str, Any]] | None] = read_rows) -> str:
    return reg.register({"id": CHECK_ID, "label": "Builds you can see but can't open or archive", "service": "console", "order": 9, "interval": 5 * 60,
                         "run": lambda: judge(read()), "breaks": BREAKS, "push": False,
                         "instructions": ["`node deploy/watchdog/watches/build-reach.mjs scan` shows what the watch sees now, without writing or sending anything.",
                                          "A row the summary shows that pipeline_build or archive can't find is read with a profile filter: look at the row's profile tag in the build_items table.",
                                          "The item goes green when the watchdog's next build reach pass (every 10 min) finds the row reachable, or the build leaves the summary."]}, owner)
