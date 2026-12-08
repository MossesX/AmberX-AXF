"""build-lookup@1: the one lookup of a build and the one active query, over the whole builds table.

The builds store (builds@1) is one table holding the builds of every build store profile; each row carries its
profile tag (`profile` and/or `profiles`, plus `project` on some rows). Rows sent from Plan Studio 2.0 before Dec 8
2026 carry the tag 'all'. A reader that looks in one named profile only cannot see those rows, so a build tagged 'all'
showed as active in the pipeline summary while build detail said not_found and archive said it did not exist
(B-3522, Dec 4-8 2026). Every Python reader and command resolves a build and lists the active builds here:

    find_build(id_or_number)                           the row whatever its profile tag (id, alias, pending id,
                                                       plan ref, or build number "B-3522" / "3522" / "#3522")
    active_rows(profile=None, project=None, status=None)
                                                       the active builds, filters really applied
    page(status, profile, limit, offset)               one page of any statuses, 'all'-aware profile filter
    in_profile(row, profile)                           the membership rule below

Membership rule: a row is in profile P when its project is P, its profile is P, P is one of its profiles, or its tag
is 'all' ('all' counts as every profile). Asking for profile 'all' (or none) is no profile filter.

Reads go through data_store (rows on axf-data after the cut, the local store file before it); nothing here writes.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any, Iterable

HERE = str(Path(__file__).resolve().parent)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

SCHEMA = "build-lookup@1"
ALL = "all"
PAGE = 200  # data_store.PAGE_MAX: rows per store read
# pipeline-2@1 (framework/core/pipeline-status.mjs): the statuses that mean a build is being worked on, with the
# statuses of builds from before pipeline 2.0 that mean the same. The summary's activeCount, the status table's
# active rows and the Active tab all count these and only these.
ACTIVE = ("pulling-main", "assigning-models", "ready", "sending", "building", "build-complete", "merging-pr", "pr-pulling-main",
          "running-ci", "merging-main", "running", "landing", "fixing")
NUMBER_RE = re.compile(r"^(?:B-?|#)?0*(\d{1,9})$", re.IGNORECASE)
ID_MAX = 200


# ---------------------------------------------------------------------------------------------- membership
def tags(row: dict[str, Any]) -> set[str]:
    """Every profile tag a row carries (project, profile, profiles)."""
    out: set[str] = set()
    for key in ("project", "profile"):
        v = row.get(key)
        if isinstance(v, str) and v.strip():
            out.add(v.strip())
    profiles = row.get("profiles")
    if isinstance(profiles, list):
        out.update(str(p).strip() for p in profiles if isinstance(p, str) and p.strip())
    return out


def in_profile(row: dict[str, Any], profile: str | None) -> bool:
    """Is the row in this profile? No profile or 'all' asked: yes. A row tagged 'all' is in every profile."""
    want = str(profile or "").strip()
    if not want or want == ALL:
        return True
    t = tags(row)
    return want in t or ALL in t


def _statuses(status: Any) -> list[str] | None:
    if status is None or status == "":
        return None
    vals = status.split(",") if isinstance(status, str) else list(status)
    out = sorted({str(v).strip()[:40] for v in vals if str(v).strip()})
    return out or None


def _newest_first(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(rows, key=lambda b: str(b.get("statusAt") or b.get("updatedAt") or b.get("createdAt") or ""), reverse=True)


# ---------------------------------------------------------------------------------------------- store reads
def _ds() -> Any:
    import data_store
    return data_store


def _scan(status: list[str] | None = None, *, deleted: bool = False) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Every row of the whole table with these statuses (any profile), whole rows, a page of PAGE at a time.
    → (rows, head) where head carries ok and rev of the first read."""
    ds = _ds()
    rows: list[dict[str, Any]] = []
    head: dict[str, Any] = {}
    if callable(getattr(ds, "builds_page", None)):
        offset = 0
        while True:
            p = ds.builds_page(status=status, project=None, limit=PAGE, offset=offset, deleted=deleted)
            if not head:
                head = {"ok": bool(p.get("ok", True)), "rev": p.get("rev", -1)}
            items = [b for b in p.get("items") or [] if isinstance(b, dict)]
            rows += items
            offset += len(items)
            if not items or offset >= int(p.get("total") or 0):
                break
        return rows, head
    import builds_store
    doc = builds_store.read()
    every = [b for b in ((doc or {}).get("builds") or []) if isinstance(b, dict) and (deleted or not b.get("deleted"))]
    if status is not None:
        every = [b for b in every if str(b.get("status") or "") in status]
    return every, {"ok": doc is not None, "rev": int(doc.get("rev") or 0) if doc is not None else -1}


def _row_by_id(build_id: str) -> dict[str, Any] | None:
    ds = _ds()
    if callable(getattr(ds, "build_row", None)):
        return ds.build_row(build_id)
    import builds_store
    return next((b for b in builds_store.builds() if isinstance(b, dict) and b.get("id") == build_id), None)


def number_of(row: dict[str, Any]) -> int | None:
    """A row's build number (B-3522 → 3522), or None."""
    m = NUMBER_RE.match(str(row.get("number") or "").strip())
    return int(m.group(1)) if m else None


def find_build(id_or_number: Any, *, deleted: bool = True) -> dict[str, Any] | None:
    """The one build with this id or number, whatever its profile tag ('all' included), or None.

    Tried in order: the id (one row read), then over the whole table the alias, the pending id, the build number
    (B-3522, 3522, #3522) and last the plan ref (a read alias of records made before one id; a live build wins).
    Deleted rows are found too unless deleted=False; callers that must not act on them check `deleted`."""
    key = str(id_or_number if id_or_number is not None else "").strip()
    if not key or len(key) > ID_MAX:
        return None
    row = _row_by_id(key)
    if isinstance(row, dict) and (deleted or not row.get("deleted")):
        return row
    every, _ = _scan(None, deleted=deleted)
    for field in ("id", "alias", "pendingId"):
        hit = next((b for b in every if b.get(field) == key), None)
        if hit is not None:
            return hit
    m = NUMBER_RE.match(key)
    if m:
        n = int(m.group(1))
        hit = next((b for b in every if number_of(b) == n), None)
        if hit is not None:
            return hit
    refs = [b for b in every if b.get("planRef") == key]
    return next((b for b in refs if not b.get("deleted")), refs[0] if refs else None)


def resolve_id(id_or_number: Any) -> str:
    """The stored id of the build this id or number names, or the input unchanged when no row has it."""
    row = find_build(id_or_number)
    return str(row.get("id")) if isinstance(row, dict) and row.get("id") else str(id_or_number or "")


# ---------------------------------------------------------------------------------------------- queries
def _filtered(rows: Iterable[dict[str, Any]], profile: str | None, project: str | None) -> list[dict[str, Any]]:
    return [b for b in rows if in_profile(b, profile) and in_profile(b, project)]


def active_rows(profile: str | None = None, project: str | None = None, status: Any = None) -> dict[str, Any]:
    """The active builds of the whole table: { $axf, ok, rev, profile, project, status, total, counts, items }.

    `profile` and `project` are both real filters (a row must be in each one given; 'all' rows are in every one),
    `status` (one, a comma list or a list) narrows the active statuses; a status that is not active matches nothing.
    `items` are the whole rows, newest status change first; `total` == len(items); `counts` per status."""
    want = _statuses(status)
    statuses = [s for s in ACTIVE if want is None or s in want]
    rows, head = _scan(list(statuses)) if statuses else ([], {"ok": True, "rev": -1})
    rows = _newest_first(_filtered(rows, profile, project))
    counts: dict[str, int] = {}
    for b in rows:
        s = str(b.get("status") or "")
        counts[s] = counts.get(s, 0) + 1
    return {"$axf": SCHEMA, "ok": bool(head.get("ok", True)), "rev": head.get("rev", -1), "profile": profile or None, "project": project or None,
            "status": statuses, "total": len(rows), "counts": dict(sorted(counts.items())), "items": rows}


def page(status: Any = None, profile: str | None = None, limit: int = 50, offset: int = 0) -> dict[str, Any]:
    """One page of the whole table, newest status change first, with the 'all'-aware profile filter:
    { ok, rev, total, counts, items }. `counts` is builds per status for the profile filter alone.

    With a profile asked for, the store answers twice (that profile's rows, then the rows tagged 'all') and the two
    are merged by id, so the page never reads more whole rows than offset + limit from each."""
    want = _statuses(status)
    limit, offset = max(0, int(limit or 0)), max(0, int(offset or 0))
    prof = str(profile or "").strip()
    ds = _ds()
    if not callable(getattr(ds, "builds_page", None)) or not prof or prof == ALL:
        if callable(getattr(ds, "builds_page", None)):
            p = ds.builds_page(status=want, project=None, limit=limit, offset=offset)
            return {"ok": bool(p.get("ok", True)), "rev": p.get("rev", -1), "total": int(p.get("total") or 0),
                    "counts": dict(p.get("counts") or {}), "items": list(p.get("items") or [])}
        rows, head = _scan(None)
        return _cut(_filtered(rows, prof, None), want, limit, offset, head)
    # the profile's own rows and the rows tagged 'all', merged by id
    need = offset + limit
    parts = []
    for tag in (prof, ALL):
        items: list[dict[str, Any]] = []
        first: dict[str, Any] | None = None
        at = 0
        while True:
            p = ds.builds_page(status=want, project=tag, limit=min(PAGE, max(need - at, 0)) if need else 0, offset=at)
            first = first or p
            got = [b for b in p.get("items") or [] if isinstance(b, dict)]
            items += got
            at += len(got)
            if not got or at >= need or at >= int(p.get("total") or 0):
                break
        parts.append((first or {}, items))
    (pa, ia), (pb, ib) = parts
    seen: dict[str, dict[str, Any]] = {}
    for b in ia + ib:
        seen.setdefault(str(b.get("id")), b)
    overlap = len(ia) + len(ib) - len(seen)  # rows tagged both (only the ones read are known)
    counts: dict[str, int] = dict(pa.get("counts") or {})
    for k, v in (pb.get("counts") or {}).items():
        counts[k] = counts.get(k, 0) + int(v or 0)
    merged = _newest_first(list(seen.values()))
    total = int(pa.get("total") or 0) + int(pb.get("total") or 0) - overlap
    return {"ok": bool(pa.get("ok", True)) and bool(pb.get("ok", True)), "rev": pa.get("rev", -1), "total": total,
            "counts": dict(sorted(counts.items())), "items": merged[offset:offset + limit]}


def _cut(rows: list[dict[str, Any]], want: list[str] | None, limit: int, offset: int, head: dict[str, Any]) -> dict[str, Any]:
    counts: dict[str, int] = {}
    for b in rows:
        s = str(b.get("status") or "")
        counts[s] = counts.get(s, 0) + 1
    if want is not None:
        rows = [b for b in rows if str(b.get("status") or "") in want]
    rows = _newest_first(rows)
    return {"ok": bool(head.get("ok", True)), "rev": head.get("rev", -1), "total": len(rows), "counts": dict(sorted(counts.items())),
            "items": rows[offset:offset + limit]}


def profile_ids(profile: str, *, deleted: bool = True) -> set[str]:
    """The ids of every row in this profile ('all' rows included), read from the whole table."""
    rows, _ = _scan(None, deleted=deleted)
    return {str(b.get("id")) for b in rows if b.get("id") and in_profile(b, profile)}


# ---------------------------------------------------------------------------------------------- detail
def _steps(b: dict[str, Any]) -> list[dict[str, Any]]:
    return [s for s in (b.get("steps") or []) if isinstance(s, dict) and not s.get("skip")]


def _step_done(s: dict[str, Any]) -> bool:
    return s.get("done") is True or s.get("status") in ("completed", "in-pr")


def table_row(b: dict[str, Any]) -> dict[str, Any]:
    """A store row as a status-table@1 row (the fields web/status-table-core.mjs buildRow gives; the screen works out
    `view` itself when a row has none). Used for active rows the profile-bound CLI table left out."""
    steps = _steps(b)
    pr = b.get("pr")
    pr_num = b.get("prNumber") if isinstance(b.get("prNumber"), int) else None
    if pr_num is None:
        m = re.search(r"(\d+)\s*$", str(pr or ""))
        pr_num = int(m.group(1)) if m else None
    pipe = b.get("pipeline") if isinstance(b.get("pipeline"), dict) else {}
    one = lambda key: (lambda vals: vals[0] if len(vals) == 1 else ("mixed" if vals else ""))(sorted({str(s.get(key)) for s in steps if s.get(key)}))  # noqa: E731
    return {
        "id": str(b.get("id") or ""), "title": str(b.get("title") or b.get("id") or ""), "status": str(b.get("status") or ""),
        "attempt": int(b.get("attempt") or 0) if b.get("status") == "failed" else 0, "flow": str(b.get("flow") or ""),
        "emergency": bool(b.get("emergency")), "emergencyBy": str((b.get("emergency") or {}).get("by") or "") if isinstance(b.get("emergency"), dict) else "",
        "steps": [{"id": str(s.get("id") or ""), "title": str(s.get("title") or s.get("text") or ""), "status": str(s.get("status") or ("completed" if _step_done(s) else "pending")),
                   "model": str(s.get("model") or ""), "account": str(s.get("account") or ""), "slot": str(s.get("slot") or "")} for s in steps],
        "done": sum(1 for s in steps if _step_done(s)), "total": len(steps),
        "model": one("model") or str(pipe.get("model") or ""), "account": one("account") or str(pipe.get("account") or ""), "slot": one("slot") or str(pipe.get("slot") or ""),
        "prNumber": pr_num, "pr": str(pr) if re.match(r"^https?://", str(pr or "")) else "", "branch": str(b.get("branch") or ""),
        "at": str(b.get("statusAt") or b.get("updatedAt") or b.get("createdAt") or ""), "by": str(b.get("statusBy") or ""),
        "createdAt": str(b.get("createdAt") or ""), "updatedAt": str(b.get("updatedAt") or ""), "number": str(b.get("number") or "")[:24],
        "profiles": sorted(tags(b)), "source": "builds-store",
    }


def detail(b: dict[str, Any]) -> dict[str, Any]:
    """A build's detail from its row alone (status history, steps, notes, PR, branch): what pipeline_build answers when
    the snapshot reader cannot place the row (a profile tag it does not know). Never the log tail (that is the host's)."""
    log = [x for x in (b.get("statusLog") or []) if isinstance(x, dict) and x.get("status")][-30:]
    notes = [x for x in (b.get("notes") or []) if isinstance(x, (dict, str))][-10:]
    return {
        "id": str(b.get("id") or ""), "number": str(b.get("number") or ""), "title": str(b.get("title") or b.get("id") or ""),
        "status": str(b.get("status") or ""), "statusAt": str(b.get("statusAt") or b.get("updatedAt") or ""), "profiles": sorted(tags(b)),
        "deleted": bool(b.get("deleted")), "pr": b.get("pr"), "branch": b.get("branch"),
        "history": [{"status": str(x.get("status"))[:40], "at": str(x.get("at") or "")[:40], "by": str(x.get("by") or "")[:80],
                     "why": str(x.get("why") or x.get("note") or "")[:300]} for x in log],
        "steps": table_row(b)["steps"], "notes": notes, "log": {"source": "", "lines": []}, "source": "builds-store",
    }
